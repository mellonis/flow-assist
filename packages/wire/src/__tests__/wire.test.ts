import { readFileSync } from 'node:fs';
import { expect, test } from 'bun:test';
import { z } from 'zod';
import pkg from '../../package.json';
import { renderSchema } from '../../scripts/gen';
import { breakingDiff } from '../compat';
import { WIRE_V, WirePush, WireReply, WireRequest, wireSchemas } from '../wire';

// One AskState as the chat writes it: the wizard state a setQuestion/answerQuestion frame
// carries, and the snapshot's `ask.state` / `pendingQuestion` draw.
const askState = {
  questions: [{ question: 'Which?', header: 'Pick', options: [{ label: 'One' }, { label: 'Two', description: 'second' }], multiSelect: false }],
  index: 0,
  drafts: [{ cursor: 0, picked: [], typing: false, text: '', caret: 0 }],
  answers: [],
  done: false,
  cancelled: false,
};

const row = {
  role: 'assistant',
  content: 'hi',
  parts: [{ kind: 'text', text: 'hi' }],
  views: [{ kind: 'shell', data: { text: 'out' }, phase: 'done', startedAt: 1 }],
};

const ask = { kind: 'confirm', body: 'run it?', path: [], owner: 'n1', request: { name: 'run_command', args: '{}', at: 1 } };

const conversation = {
  id: 's1',
  title: 'A conversation',
  status: 'working',
  tree: [{ key: 'n1', label: 'task', kind: 'task', depth: 0, status: 'working', latest: 'read_file', startedAt: 1, until: null, below: 0, shell: { id: 'j1', command: 'bun test', state: 'running', running: true, ms: 10, lines: 2 } }],
  queue: [{ text: 'next' }, { text: 'with an image', image: true }, { text: 'check the logs', by: 'model' }, { text: 'the diff is clean', by: { sibling: 'review' } }],
  ask,
  snap: {
    version: 3,
    busy: 'turn',
    activity: { label: '⚙ read_file(…)', phase: 'thinking', verb: 'Reading', toolCount: 1, turnTokens: 42 },
    pendingConfirm: null,
    pendingQuestion: null,
    held: true,
    queued: [{ text: 'next' }, { text: 'with an image', image: true }, { text: 'check the logs', by: 'model' }, { text: 'the diff is clean', by: { sibling: 'review' } }],
    inboxDrawn: [{ label: 'scout', head: 'task finished: all good' }],
    autoMode: 'ask',
    continueOffer: false,
    emptyAnswer: false,
    plan: [{ id: 't1', text: 'write the test', status: 'pending' }],
    prompts: ['a question', '/notes open'],
    shellCwd: '/project',
    // Where the shell has been this session, newest first — what `/cd` completes against.
    recentCwd: ['/project/sub', '/project'],
    images: [1, 2],
    // What each `[Image #N]` token stands for: the newest names and sizes, the same
    // order and window as `images`.
    imageBriefs: [{ n: 1, name: 'shot.png', width: 640, height: 480 }, { n: 2, name: 'plain.png' }],
  },
};

// Every request the socket client pushes today (src/server/client.ts): the handshake
// verbs and the write side, with the keys each one carries.
const requests: Record<string, Record<string, unknown>> = {
  subscribe: { op: 'subscribe' },
  // The first frame of a connection states the dialect; a client that states none speaks
  // the daemon's own.
  'subscribe/preamble': { v: WIRE_V, op: 'subscribe' },
  events: { op: 'events' },
  snapshot: { n: 1, op: 'snapshot' },
  attach: { n: 2, op: 'attach' },
  send: { n: 3, op: 'send', id: 's1', text: 'hello', opts: { steered: true, fromInbox: true } },
  'send/skill': { n: 4, op: 'send', id: 's1', text: 'run the skill', opts: { skill: { id: 'k1', source: 'project', path: '/x/SKILL.md', hash: 'abc', framed: 'body' } } },
  stop: { op: 'stop', id: 's1', key: 'Esc' },
  answerConfirm: { op: 'answerConfirm', id: 's1', ok: true, by: 'dismiss', node: 'n1' },
  answerAsk: { op: 'answerAsk', id: 's1', text: 'in my own words' },
  setQuestion: { op: 'setQuestion', id: 's1', state: askState },
  answerQuestion: { op: 'answerQuestion', id: 's1', state: askState },
  stepParentAsk: { op: 'stepParentAsk', id: 's1', state: askState, node: 'n1' },
  markRead: { op: 'markRead', id: 's1' },
  loadedList: { op: 'loadedList', id: 's1' },
  // The `/skill` family: the person's load (the name and their text beside it) and the two
  // trust-record writes — the skill's (`/skill trust <name>`, nothing sent) and the agent
  // file's own (`recordAgentStart`, what `/subagent @agent`'s first start records through).
  skillLoad: { n: 102, op: 'skillLoad', id: 's1', name: 'notes/review' },
  'skillLoad/text': { n: 102, op: 'skillLoad', id: 's1', name: 'notes/review', text: 'focus on the diff' },
  skillTrust: { n: 103, op: 'skillTrust', id: 's1', name: 'notes/review' },
  agentTrust: { n: 104, op: 'agentTrust', id: 's1', name: 'nightly' },
  // The hash the person was asked about (the face carries the object its own read made):
  // the record binds to those bytes and refuses when the file has moved from them.
  'agentTrust/hash': { n: 105, op: 'agentTrust', id: 's1', name: 'nightly', hash: '4f042727a1b2c3d4' },
  // The `/plugins` family: the person's own CLI over the plugin registry, on the daemon.
  // `yes` is the CLI's `--yes` — the second call after the person answered the retarget
  // question the first refusal carried.
  pluginList: { n: 106, op: 'pluginList' },
  pluginTrust: { n: 107, op: 'pluginTrust', name: 'wb-tracker' },
  'pluginTrust/yes': { n: 108, op: 'pluginTrust', name: 'wb-tracker', yes: true },
  pluginRemove: { n: 109, op: 'pluginRemove', name: 'wb-tracker' },
  // The `/export` verb: the person's `/export [path]` on the daemon — the session's
  // journal read and the document written where the machine's files are. `path` is what
  // the person typed (`~` the home); with none the document is `session-<id>.md` in the
  // session's shell directory.
  exportSession: { n: 110, op: 'exportSession', id: 's1' },
  'exportSession/path': { n: 111, op: 'exportSession', id: 's1', path: '~/notes/session.md' },
  // The `/usage` verb: the person's report body over the session's usage home, the same
  // body the chat's `/usage` draws. `arg` is the words after `/usage` — `export`, `all`,
  // `days:N`, `since:DATE` — and with none it is the live line over the three tables.
  usage: { n: 112, op: 'usage', id: 's1' },
  'usage/arg': { n: 113, op: 'usage', id: 's1', arg: 'all days:30 export' },
  sessions: { n: 26, op: 'sessions' },
  maintain: { n: 90, op: 'maintain' },
  pipelineLaunch: { n: 91, op: 'pipelineLaunch', spec: { agentFile: 'nightly', project: '/project', dedupeKey: 'slot-2026-12-05T04:00', source: { kind: 'person' }, draft: 'tidy the cache', facts: [{ label: 'cache', text: '4 entries' }] } },
  // A launch that names its pipeline, and a rehearsal: the pipeline's name rides the claim
  // and the ledger row, `dryRun` marks a run that writes nothing.
  'pipelineLaunch/named': { n: 91, op: 'pipelineLaunch', spec: { agentFile: 'nightly', project: '/project', dedupeKey: 'slot-2026-12-05T04:00', source: { kind: 'schedule', id: 'sch-1' }, pipeline: 'nightly-tidy', dryRun: true, caughtUp: true, params: { scope: 'all' } } },
  // A plugin's own call is a launch source beside its event lanes.
  'pipelineLaunch/plugin': { n: 91, op: 'pipelineLaunch', spec: { agentFile: 'nightly', dedupeKey: 'plugin:feed:7', source: { kind: 'plugin', plugin: 'feed' }, pipeline: 'nightly-tidy', dryRun: true } },
  // A launch with no project: the run starts in the shell's default directory.
  'pipelineLaunch/no-project': { n: 91, op: 'pipelineLaunch', spec: { agentFile: 'nightly', dedupeKey: 'manual-1', source: { kind: 'person' } } },
  pipelineTrigger: { n: 97, op: 'pipelineTrigger', spec: { dedupeKey: 'slot-2026-12-05T04:00', source: { kind: 'event', plugin: 'feed', key: 'item-7' }, facts: [{ label: 'item', text: 'changed' }] } },
  // A plugin's own call is a source of its own beside its event lanes.
  'pipelineTrigger/plugin': { n: 97, op: 'pipelineTrigger', spec: { dedupeKey: 'plugin:feed:7', source: { kind: 'plugin', plugin: 'feed' } } },
  pipelineRuns: { n: 92, op: 'pipelineRuns', sourceKey: 'schedule:nightly' },
  'pipelineRuns/all': { n: 93, op: 'pipelineRuns' },
  // `pipeline` narrows the ledger to the rows carrying a pipeline's name, across every lane.
  'pipelineRuns/pipeline': { n: 128, op: 'pipelineRuns', pipeline: 'nightly-tidy' },
  pipelineRecover: { n: 98, op: 'pipelineRecover' },
  // The definitions the daemon reads, one definition's detail, the person's own run and
  // the door's answer before it, and the person's own levers over a definition.
  pipelineList: { n: 120, op: 'pipelineList', project: '/project' },
  pipelineDetail: { n: 121, op: 'pipelineDetail', name: 'nightly-tidy', project: '/project' },
  pipelineRun: { n: 122, op: 'pipelineRun', name: 'nightly-tidy', args: { scope: 'all', times: 3, force: true }, opts: { dryRun: true, dedupeKey: 'manual-2026-12-05', project: '/project' } },
  'pipelineRun/bare': { n: 122, op: 'pipelineRun', name: 'nightly-tidy', args: {} },
  pipelineCanRun: { n: 123, op: 'pipelineCanRun', name: 'nightly-tidy', project: '/project' },
  pipelineEnable: { n: 124, op: 'pipelineEnable', name: 'nightly-tidy' },
  pipelineDisable: { n: 125, op: 'pipelineDisable', name: 'nightly-tidy', project: '/project' },
  pipelineNew: { n: 126, op: 'pipelineNew', name: 'nightly-tidy' },
  pipelineRemove: { n: 127, op: 'pipelineRemove', name: 'nightly-tidy', project: '/project' },
  // A schedule entry names the pipeline it runs: one of a cron line, a wall time or an
  // interval, with the zone, arguments, catch-up, rehearsal and project around them.
  scheduleAdd: { n: 94, op: 'scheduleAdd', spec: { pipeline: 'nightly-tidy', cron: '0 4 * * *', timezone: 'Europe/Moscow', project: '/project', enabled: true } },
  'scheduleAdd/args': { n: 94, op: 'scheduleAdd', spec: { id: 'sch-1', pipeline: 'release-notes', at: '2026-12-06T04:00', args: { scope: 'all' }, catchUp: 'once', dryRun: true } },
  'scheduleAdd/every': { n: 94, op: 'scheduleAdd', spec: { pipeline: 'pool-watch', every: '15m' } },
  scheduleRemove: { n: 95, op: 'scheduleRemove', id: 'sch-1' },
  scheduleList: { n: 96, op: 'scheduleList' },
  schedulePause: { n: 129, op: 'schedulePause', id: 'sch-1' },
  scheduleResume: { n: 130, op: 'scheduleResume', id: 'sch-1' },
  // The person's trigger bindings: the read, the pause lever, and a binding removed.
  triggersList: { n: 131, op: 'triggersList' },
  triggersPause: { n: 132, op: 'triggersPause', rule: 'repo-release' },
  triggersResume: { n: 133, op: 'triggersResume', rule: 'repo-release' },
  triggersRemove: { n: 134, op: 'triggersRemove', rule: 'repo-release' },
  // A parked session's journals compressed and put back, and what a kill would end.
  archive: { n: 135, op: 'archive', id: 's1' },
  unarchive: { n: 136, op: 'unarchive', id: 's1' },
  busy: { n: 137, op: 'busy' },
  rename: { n: 27, op: 'rename', id: 's1', title: 'A new name' },
  moveToProject: { n: 28, op: 'moveToProject', id: 's1', project: '/project/b' },
  remove: { n: 29, op: 'remove', id: 's1' },
  askConfirm: { op: 'askConfirm', id: 's1', request: { title: 'Skill', line: 'Trust it?', hint: 'y/n' }, name: 'skill' },
  askUser: { op: 'askUser', id: 's1', questions: [{ question: 'Which?', options: [{ label: 'One' }, { label: 'Two' }] }] },
  enqueue: { op: 'enqueue', id: 's1', text: 'later' },
  setScreen: { op: 'setScreen', id: 's1', items: [{ label: 'Board: Frontend', text: 'cursor on ABC-12' }] },
  screenOpened: { op: 'screenOpened', id: 's1', request: 'screen-1', result: { ok: true, deferred: true, text: 'not open yet' } },
  'screenOpened/refused': { op: 'screenOpened', id: 's1', request: 'screen-1', result: { refused: 'the person is in another session' } },
  resume: { n: 20, op: 'resume', id: 's1', text: 'carry on', origin: 'person' },
  post: { n: 21, op: 'post', id: 's1', text: 'outside data', origin: 'plugin' },
  'resume/model-shell': { n: 22, op: 'resume', id: 's1', text: 'pose', origin: 'model-shell' },
  'send/voice': { n: 23, op: 'send', id: 's1', text: 'hello', origin: 'person' },
  'send/model-shell': { n: 24, op: 'send', id: 's1', text: 'pose', origin: 'model-shell' },
  'enqueue/voice': { n: 25, op: 'enqueue', id: 's1', text: 'later', origin: 'person' },
  engine: { n: 30, op: 'engine', id: 's1' },
  context: { n: 78, op: 'context', id: 's1' },
  setModel: { n: 79, op: 'setModel', id: 's1', model: 'the-model' },
  'setModel/default': { n: 80, op: 'setModel', id: 's1', model: null },
  setEffort: { n: 81, op: 'setEffort', id: 's1', effort: 'high' },
  'setEffort/default': { n: 82, op: 'setEffort', id: 's1', effort: null },
  setAutoMode: { n: 31, op: 'setAutoMode', id: 's1', mode: 'reads' },
  holdQueue: { n: 32, op: 'holdQueue', id: 's1' },
  releaseQueue: { n: 33, op: 'releaseQueue', id: 's1' },
  pushPrompt: { n: 34, op: 'pushPrompt', id: 's1', line: '/notes open' },
  takeBackLast: { n: 35, op: 'takeBackLast', id: 's1' },
  takeBackAllOwn: { n: 38, op: 'takeBackAllOwn', id: 's1' },
  restoreQueue: { n: 36, op: 'restoreQueue', id: 's1' },
  shell: { n: 50, op: 'shell', id: 's1', cmd: 'bun test' },
  'shell/background': { n: 51, op: 'shell', id: 's1', cmd: 'bun test &', background: true },
  jobs: { n: 52, op: 'jobs', id: 's1' },
  jobOutput: { n: 58, op: 'jobOutput', id: 's1', name: 'sh-1' },
  killJob: { n: 53, op: 'killJob', id: 's1', name: 'sh-1' },
  shellEnv: { n: 54, op: 'shellEnv', id: 's1' },
  interactiveStart: { n: 56, op: 'interactiveStart', id: 's1', line: 'echo hi' },
  recordInteractive: { n: 55, op: 'recordInteractive', id: 's1', record: { recording: 'hello\n', argv: ['echo hi'], result: { code: 0, ms: 12, recorded: true } } },
  interactiveAbort: { n: 57, op: 'interactiveAbort', id: 's1', reason: 'the terminal went away' },
  newSession: { n: 40, op: 'newSession' },
  'newSession/carry': { n: 45, op: 'newSession', carry: { prompts: ['a question', '/notes open'], turn: 7, verb: 'Reading', drawnRows: [{ role: 'note', content: 'as drawn' }], carryFrom: 's0' } },
  close: { n: 41, op: 'close', id: 's1', kind: 'park' },
  fork: { n: 42, op: 'fork', id: 's1', kind: 'fork' },
  'fork/btw': { n: 43, op: 'fork', id: 's1', kind: 'btw', text: 'b1' },
  persist: { n: 44, op: 'persist', id: 's1' },
  openSession: { n: 60, op: 'openSession', id: 's1' },
  show: { n: 61, op: 'show', id: 's1' },
  compact: { n: 62, op: 'compact', id: 's1' },
  btw: { n: 63, op: 'btw', id: 's1', text: 'what changed?' },
  setCwd: { n: 64, op: 'setCwd', id: 's1', target: { kind: 'dir', dir: '/project/sub' } },
  'setCwd/default': { n: 65, op: 'setCwd', id: 's1', target: { kind: 'default' } },
  'setCwd/previous': { n: 66, op: 'setCwd', id: 's1', target: { kind: 'previous' } },
  completePath: { n: 100, op: 'completePath', id: 's1', word: 'pro' },
  'completePath/dirsOnly': { n: 101, op: 'completePath', id: 's1', word: '~/work/', dirsOnly: true },
  startChild: { n: 67, op: 'startChild', id: 's1', spec: { kind: 'subagent', label: 'review the diff', prompt: 'review it', journalLine: '/subagent review it', writes: 'ask' } },
  children: { n: 68, op: 'children', id: 's1' },
  tellChild: { n: 69, op: 'tellChild', id: 's1', node: 'n1', text: 'also check the tests' },
  stopChild: { n: 70, op: 'stopChild', id: 's1', node: 'n1' },
  'stopChild/all': { n: 71, op: 'stopChild', id: 's1', node: null },
  closeChild: { n: 75, op: 'closeChild', id: 's1', node: 'n1' },
  memory: { n: 72, op: 'memory', id: 's1' },
  forgetMemory: { n: 73, op: 'forgetMemory', id: 's1', facts: [{ scope: 'project', id: 'f1' }] },
  acceptMemory: { n: 74, op: 'acceptMemory', id: 's1', facts: [{ scope: 'global', id: 'f2', hash: 'abc' }] },
  note: { n: 76, op: 'note', id: 's1', text: 'now in /project' },
  pluginNote: { n: 83, op: 'pluginNote', id: 's1', text: 'a plugin says' },
  pluginCall: { n: 99, op: 'pluginCall', plugin: 'watcher', call: 'status' },
  setDraft: { n: 84, op: 'setDraft', id: 's1', text: 'a half-written line' },
  retire: { n: 85, op: 'retire', id: 's1' },
  answerSeen: { n: 86, op: 'answerSeen', id: 's1', node: 'n1' },
  attachImage: { n: 77, op: 'attachImage', id: 's1', path: '/project/shot.png' },
  hello: { n: 88, op: 'hello' },
  reload: { n: 89, op: 'reload' },
};

// Every reply the daemon writes today (src/server/daemon.ts): one per answer shape.
const replies: Record<string, Record<string, unknown>> = {
  accepted: { n: 1, ok: true },
  snapshot: { n: 2, ok: true, snapshot: { conversations: [conversation] } },
  attach: { n: 3, ok: true, conversations: [conversation], rows: [{ id: 's1', rows: [row] }] },
  send: { n: 4, ok: true, id: 's1', accepted: true },
  applied: { n: 5, ok: true, outcome: { ok: 'applied' } },
  stale: { n: 6, ok: false, error: 'stale: the ask is already answered or has gone away', stale: true, outcome: { ok: 'stale' } },
  refused: { n: 7, ok: false, error: 'askUser is unavailable over the daemon' },
  'refused-answer': { n: 8, ok: false, error: 'setQuestion: the wizard state is required', outcome: { ok: 'refused', error: 'setQuestion: the wizard state is required' } },
  sessions: { n: 26, ok: true, sessions: [{ id: 's1', title: 'A conversation', project: null, status: 'done', outcome: { status: 'done', artifact: '!1', summary: 'shipped', at: '2026-12-04T10:00:00.000Z' }, updatedAt: '2026-12-04T10:00:00.000Z', lock: 'ours', bytes: 10, turns: 2, text: '', dir: '/sessions' }] },
  maintain: { n: 90, ok: true, pruned: 1, swept: 0 },
  pipelineLaunch: { n: 91, ok: true, sessionId: 's1' },
  pipelineTrigger: { n: 97, ok: true, deliveredTo: 'run', deferrals: 2 },
  pipelineRuns: {
    n: 92,
    ok: true,
    runs: [
      { sourceKey: 'schedule:nightly', dedupeKey: 'slot-2026-12-05T04:00', startedAt: '2026-12-05T04:00:00.000Z', endedAt: '2026-12-05T04:01:00.000Z', verdict: 'outcome', outcomeStatus: 'done', summary: 'tidied', deferrals: [], driver: 'auto', handedBack: true, pipeline: 'nightly-tidy', sessionId: 's1', params: { scope: 'all' } },
      { sourceKey: 'person', dedupeKey: 'manual-2026-12-05', startedAt: '2026-12-05T09:00:00.000Z', deferrals: [], pipeline: 'nightly-tidy', dryRun: true },
    ],
    live: [{ sessionId: 's1', title: 'the nightly tidy', sourceKey: 'schedule:nightly', dedupeKey: 'slot-2026-12-05T04:00', agent: 'nightly', driver: 'auto', startedAt: '2026-12-05T04:00:00.000Z', deferrals: 1 }],
  },
  pipelineRecover: { n: 98, ok: true, recovered: ['s1'] },
  // `pipelineList`: the definitions the daemon read, the entries a project file shadows
  // and the files that could not be read — a broken definition listed with its reason.
  pipelineList: {
    n: 120,
    ok: true,
    rows: [
      {
        name: 'nightly-tidy',
        agent: 'nightly',
        def: {
          name: 'nightly-tidy',
          description: 'The nightly tidy',
          agent: 'nightly',
          args: { scope: { type: 'string', required: true, description: 'what to tidy' }, times: { type: 'number', default: 1 } },
          allow: '*',
          disabled: false,
          seed: 'tidy the cache',
          origin: { kind: 'person', path: '/state/pipelines/nightly-tidy.yaml' },
        },
        origin: { kind: 'person', path: '/state/pipelines/nightly-tidy.yaml' },
        off: 'you',
      },
      { name: 'broken-one', broken: 'the file name «broken-one» is not a pipeline name', origin: { kind: 'project', path: '/project/.flow-assist/pipelines/broken-one.yaml' }, off: 'file' },
    ],
    shadowed: [{ name: 'nightly-tidy', origin: { kind: 'person', path: '/state/pipelines/nightly-tidy.yaml' } }],
    errors: [{ path: '/project/.flow-assist/pipelines/broken.yaml', message: 'the file name «broken» is not a pipeline name — letters, digits and - before .yaml' }],
  },
  // `pipelineDetail`: the definition, the agent file it names, the schedule entries that
  // start it and its ledger rows — and the schedule read's own error when it could not
  // read them, so the entry, the agent and the runs still show.
  pipelineDetail: {
    n: 121,
    ok: true,
    entry: {
      name: 'nightly-tidy',
      agent: 'nightly',
      def: {
        name: 'nightly-tidy',
        agent: 'nightly',
        args: { scope: { type: 'string', required: true } },
        allow: ['feed'],
        disabled: false,
        origin: { kind: 'person', path: '/state/pipelines/nightly-tidy.yaml' },
      },
      origin: { kind: 'person', path: '/state/pipelines/nightly-tidy.yaml' },
    },
    agent: {
      id: 'nightly',
      name: 'nightly',
      description: 'The nightly tidy',
      params: [{ name: 'scope', optional: false }],
      tools: ['shell'],
      scope: 'project',
      skills: ['review'],
      auto: 'reads',
      model: 'fast',
      writes: 'ask',
      onAsk: [{ match: { tool: 'run_command', kind: 'y/n', pattern: 'rm .*' }, do: 'decline' }],
      body: 'Tidy {{scope}}.\n',
      path: '/state/agents/nightly.md',
      source: { kind: 'person' },
      hash: 'abc123',
    },
    schedules: [{ id: 'sch-1', pipeline: 'nightly-tidy', cron: '0 4 * * *', timezone: 'Europe/Moscow', origin: { kind: 'person', path: '/state/schedules.yaml' } }],
    scheduleError: 'schedules: the file cannot be read',
    runs: [{ sourceKey: 'schedule:sch-1', dedupeKey: 'slot-2026-12-05T04:00', startedAt: '2026-12-05T04:00:00.000Z', deferrals: [], verdict: 'outcome', outcomeStatus: 'done', pipeline: 'nightly-tidy', sessionId: 's1' }],
  },
  'pipelineDetail/plain': { n: 121, ok: true, entry: { name: 'nightly-tidy' }, schedules: [], runs: [] },
  // `pipelineRun`: the door's whole result under `result` — the session it started, or its
  // reason and words; a frame refused by its shape refuses the plain way.
  'pipelineRun/started': { n: 122, ok: true, result: { ok: true, sessionId: 's1' } },
  'pipelineRun/refused': { n: 122, ok: true, result: { ok: false, reason: 'cap-reached', message: 'every concurrency lane is busy' } },
  'pipelineRun/invalid-args': { n: 122, ok: true, result: { ok: false, reason: 'invalid-args', message: 'times must be a number' } },
  // `pipelineCanRun`: the door's answer under `can`, its `ok` never standing in for the
  // reply's own.
  'pipelineCanRun/yes': { n: 123, ok: true, can: { ok: true } },
  'pipelineCanRun/no': { n: 123, ok: true, can: { ok: false, reason: 'agent-not-found', message: 'the agent file «nightly» is not trusted' } },
  'pipelineEnable/on': { n: 124, ok: true },
  'pipelineDisable/off': { n: 125, ok: true },
  'pipelineNew/made': { n: 126, ok: true },
  'pipelineRemove/gone': { n: 127, ok: true },
  scheduleAdd: { n: 94, ok: true, id: 'sch-1' },
  scheduleRemove: { n: 95, ok: true },
  schedulePause: { n: 129, ok: true },
  scheduleResume: { n: 130, ok: true },
  // `triggersList`: the person's bindings, one row per rule, sorted by rule.
  triggersList: { n: 131, ok: true, triggers: [{ rule: 'repo-release', pipelines: ['release-notes'], paused: false, project: '/project' }, { rule: 'issue-opened', pipelines: ['triage'], paused: true }] },
  triggersPause: { n: 132, ok: true },
  triggersResume: { n: 133, ok: true },
  triggersRemove: { n: 134, ok: true },
  archive: { n: 135, ok: true },
  unarchive: { n: 136, ok: true },
  // `busy`: the words a kill of this daemon would end, one line per thing running.
  busy: { n: 137, ok: true, running: ['a turn is running in «the nightly tidy»', 'a child is working — «review»', 'a job is running — «sleep 30»'] },
  'busy/none': { n: 137, ok: true, running: [] },
  // `scheduleList`: the entries as the daemon lists them — the spec with its id, the next
  // planned instant (null on a spent one-shot or nothing planned yet), the reason a broken
  // entry cannot fire, the lever that turned it off and the file it was read from.
  scheduleList: {
    n: 96,
    ok: true,
    schedules: [
      { id: 'sch-1', pipeline: 'nightly-tidy', cron: '0 4 * * *', timezone: 'Europe/Moscow', project: '/project', args: { scope: 'all' }, catchUp: 'once', enabled: true, nextAt: '2026-12-05T01:00:00.000Z', origin: { kind: 'person', path: '/state/schedules.yaml' } },
      { id: 'sch-2', pipeline: 'release-notes', at: '2026-12-06T04:00', dryRun: true, spent: true, nextAt: null, off: 'you', origin: { kind: 'person', path: '/state/schedules.yaml' } },
      { id: 'sch-3', pipeline: 'broken-one', every: '15m', broken: 'the pipeline «broken-one» is broken: no agent file', off: 'file', origin: { kind: 'person', path: '/state/schedules.yaml' } },
    ],
  },
  takeBackLast: { n: 35, ok: true, text: 'next' },
  'takeBackLast/none': { n: 37, ok: true, text: null },
  takeBackAllOwn: { n: 38, ok: true, ownTexts: ['first', 'second'] },
  'takeBackAllOwn/none': { n: 39, ok: true, ownTexts: null },
  restoreQueue: { n: 36, ok: true, texts: ['next', 'and then'] },
  jobs: { n: 52, ok: true, jobs: [{ id: 'sh-1', command: 'sleep 30', state: 'running', running: true, ms: 10, lines: 0 }] },
  jobOutput: { n: 58, ok: true, jobOutput: { data: { command: 'sleep 30', cwd: '/project', text: 'hi\n' }, startedAt: 1700000000000 } },
  shellEnv: { n: 54, ok: true, shellEnv: { cwd: '/project', env: { HOME: '/home/me', PATH: '/bin' } } },
  newSession: { n: 40, ok: true, id: 's1' },
  fork: { n: 42, ok: true, id: 's2' },
  setCwd: { n: 64, ok: true, cwd: '/project/sub' },
  // A path word's candidates, as the completer answers them: a directory keeps its
  // trailing `/`, each value under the word's own directory part, with its row name
  // beside it — and the directory the words are relative to (`cwd`).
  'completePath': { n: 100, ok: true, candidates: ['proj/', 'a\\ b.txt'], names: { 'proj/': 'proj/', 'a\\ b.txt': 'a\\ b.txt' }, cwd: '/work' },
  startChild: { n: 67, ok: true, node: 'n1' },
  children: { n: 68, ok: true, children: { running: [{ node: 'n1', label: 'review', kind: 'subagent', status: 'working' }], ended: [{ label: 'earlier', kind: 'task', outcome: 'answer' }], endedShells: [{ id: 'sh-2', command: 'echo bye', state: 'exited 5', running: false, ms: 300, lines: 1 }] } },
  memory: { n: 72, ok: true, memory: { global: [{ scope: 'global', id: 'f1', text: 'likes tea' }], project: [], projectLabel: '~/p/app' } },
  loadedList: {
    n: 87,
    ok: true,
    list: {
      skills: {
        skills: [{ id: 'notes/review', name: 'review', description: 'Review a diff', body: 'Read the diff.\n', path: '/plugins/notes/skills/review/SKILL.md', dir: '/plugins/notes/skills/review', source: { kind: 'plugin', plugin: 'notes' }, notes: ['extra key'], hash: 'abc', files: 2, bytes: 640, plugin: 'notes', shadowed: false, standing: 'recorded' }],
        shadowed: [],
        failed: [{ id: 'broken', path: '/p/.flow-assist/skills/broken/SKILL.md', source: { kind: 'project' }, errors: [{ path: '/p/.flow-assist/skills/broken/SKILL.md', line: 1, message: 'description is required' }] }],
        errors: [{ path: '/p/.flow-assist/skills/broken/SKILL.md', line: 1, message: 'description is required' }],
        projectRead: true,
        projectDir: '/p/.flow-assist/skills',
        personDir: '/state/skills',
      },
      agents: {
        agents: [{ id: 'nightly', name: 'nightly', description: 'The nightly tidy', params: [{ name: 'scope', optional: false }], tools: ['shell'], skills: ['review'], auto: 'reads', model: 'fast', writes: 'ask', onAsk: [{ match: { tool: 'run_command', kind: 'y/n', pattern: 'rm .*' }, do: 'decline' }, { match: { kind: 'question' }, do: { answer: 'tidying {{scope}}' } }], body: 'Tidy {{scope}}.\n', path: '/state/agents/nightly.md', source: { kind: 'person' }, hash: 'def', standing: 'unrecorded' }],
        shadowed: [],
        failed: [],
        errors: [],
        projectRead: true,
        projectDir: '/p/.flow-assist/agents',
        personDir: '/state/agents',
      },
    },
  },
  // The `/skill` family's fates: the load sent its message into the conversation, the
  // y/n went out and its answer completes the flow, or the record stands and the reply
  // carries the host's own note for it.
  'skillLoad/sent': { n: 102, ok: true, sent: true },
  'skillLoad/asked': { n: 103, ok: true, asked: true },
  'skillTrust/recorded': { n: 104, ok: true, note: 'skill «notes/review» is trusted: the model may load this content (2 files).' },
  // The `/plugins` family's answers: the listing the CLI draws (each row is the CLI's own
  // line beside the name and version a face acts on) and the CLI's success line under the
  // one fate word `note`.
  'pluginList/listed': {
    n: 106,
    ok: true,
    lines: ['wb-tracker  v1.2.1  [active] (archive)', 'notes  v0.2.0  [active, not trusted — flow-assist plugins trust notes]'],
    plugins: [
      { name: 'wb-tracker', version: '1.2.1', line: 'wb-tracker  v1.2.1  [active] (archive)' },
      { name: 'notes', version: '0.2.0', line: 'notes  v0.2.0  [active, not trusted — flow-assist plugins trust notes]' },
    ],
  },
  'pluginTrust/trusted': { n: 107, ok: true, note: "plugin 'wb-tracker' trusted: /p/plugins-available/wb-tracker — restart the assistant for the change to take effect" },
  'pluginRemove/removed': { n: 109, ok: true, note: "plugin 'wb-tracker' removed — restart the assistant for the change to take effect" },
  // The `/export` verb's answer: the host's own note, with the path filled — the chat's
  // sentence, either fill of it. No new key rides the reply.
  'exportSession/exported': { n: 110, ok: true, note: 'Exported this session to ~/session-2026-12-15T10-00-00-4f2a.md' },
  'exportSession/from-rows': { n: 111, ok: true, note: 'Exported this session to ~/session-2026-12-15T10-00-00-4f2a.md — no journal yet, so from the rows this screen holds' },
  // The `/usage` answer: the report body as the LINES the chat's `/usage` draws (the
  // `pluginList` key) and the same body whole under `value` — one assembly, two shapings,
  // both redacted at the door.
  'usage/drawn': {
    n: 112,
    ok: true,
    lines: [
      'this session: 120 prompt + 30 completion tokens; cache hit rate 60%; context 1200 used',
      '',
      'by day',
      '|  | prompt | output | cache read | cache write | hit rate |',
      '|---|---|---|---|---|---|',
    ],
    value: 'this session: 120 prompt + 30 completion tokens; cache hit rate 60%; context 1200 used\n\nby day\n|  | prompt | output | cache read | cache write | hit rate |\n|---|---|---|---|---|---|',
  },
  attachImage: { n: 77, ok: true, image: 1 },
  hello: { n: 88, ok: true, flip: 1 },
  'hello/keys': { n: 88, ok: true, flip: 1, keys: { chatFocus: ['ctrl+]'], board: ['b'] } },
  reload: { n: 89, ok: true, applied: ['ai.model'], needsRestart: ['sessions.dir'] },
  context: {
    n: 78,
    ok: true,
    context: { reading: { used: 1200, window: 200000, ratio: 0.006, measured: true, parts: [{ label: 'messages', tokens: 1200 }] }, stubbed: 2, recalled: 1 },
  },
  engine: {
    n: 30,
    ok: true,
    engine: {
      plan: [{ id: 't1', text: 'write the test', status: 'pending' }, { id: 't2', text: 'read the code', status: 'in_progress' }],
      prompts: ['a question', '/notes open'],
      queue: ['next'],
      autoMode: 'reads',
      shellCwd: '/project',
      recentCwd: ['/project/sub', '/project'],
    },
  },
};

test("the wire source describes today's frames 1:1: every op name and frame key survives", () => {
  for (const [name, frame] of Object.entries(requests)) {
    const parsed = WireRequest.safeParse(frame);
    expect({ name, ok: parsed.success, issues: parsed.success ? [] : parsed.error.issues }).toEqual({ name, ok: true, issues: [] });
    expect(parsed.data as unknown).toEqual(frame);
  }
  for (const [name, frame] of Object.entries(replies)) {
    const parsed = WireReply.safeParse(frame);
    expect({ name, ok: parsed.success, issues: parsed.success ? [] : parsed.error.issues }).toEqual({ name, ok: true, issues: [] });
    expect(parsed.data as unknown).toEqual(frame);
  }
  const pushes: Record<string, Record<string, unknown>> = {
    snapshot: { push: 'snapshot', snapshot: { conversations: [conversation] } },
    rows: { push: 'event', event: { type: 'rows', id: 's1', rows: [row] } },
    'turn-end': { push: 'event', event: { type: 'turn-end', id: 's1', end: { kind: 'turn', outcome: 'answer', ms: 1200, tokens: 30 } } },
    ask: { push: 'event', event: { type: 'ask', id: 's1', kind: 'question', body: 'which?' } },
    'ask/reply-by': { push: 'event', event: { type: 'ask', id: 's1', kind: 'question', body: 'which?', identity: { askId: 'ask-1', at: '2026-12-05T04:00:00.000Z' }, replyBy: '2026-12-05T04:15:00.000Z' } },
    'ask-done': { push: 'event', event: { type: 'ask-done', id: 's1', ok: null } },
    toast: { push: 'event', event: { type: 'toast', text: 'saved' } },
    inbox: { push: 'event', event: { type: 'inbox', id: 's1', count: 2, key: 'result A' } },
    'inbox/outcome': { push: 'event', event: { type: 'inbox', id: 's1', count: 1, key: 'shipped it — @nightly', kind: 'outcome', outcome: { status: 'done', summary: 'shipped it' } } },
    'inbox/recovered': { push: 'event', event: { type: 'inbox', id: 's1', count: 1, key: 'recovered — @nightly', kind: 'recovered' } },
    openScreen: { push: 'event', event: { type: 'openScreen', id: 's1', request: 'screen-1', plugin: 'notes:board', params: { filter: 'mine' } } },
    writeApplied: { push: 'event', event: { type: 'writeApplied', id: 's1' } },
    up: { push: 'event', event: { type: 'up' } },
    down: { push: 'event', event: { type: 'down' } },
    refused: { push: 'event', event: { type: 'refused', dialect: '2' } },
  };
  for (const [name, frame] of Object.entries(pushes)) {
    const parsed = WirePush.safeParse(frame);
    expect({ name, ok: parsed.success, issues: parsed.success ? [] : parsed.error.issues }).toEqual({ name, ok: true, issues: [] });
    expect(parsed.data as unknown).toEqual(frame);
  }
  // The op vocabulary is exactly the verbs the daemon switches on: a schema that lost one
  // would still parse the rest, so name every op and check it is offered.
  expect(opNamesOf(WireRequest)).toEqual(Object.keys(requests).filter((k) => !k.includes('/')).sort());
});

test('a pluginCall round trip and a pluginEvent push parse on the wire', () => {
  // The two halves of a plugin ride the same wire: `pluginCall` names the plugin, the
  // verb it offers and the arguments it carries (each plugin spells its own); its answer
  // is the call's return in `value`.
  const call = { n: 99, op: 'pluginCall', plugin: 'watcher', call: 'status' };
  expect(WireRequest.safeParse(call).success).toBe(true);
  const callWithArgs = { n: 100, op: 'pluginCall', plugin: 'watcher', call: 'tail', args: { kind: 'log', lines: 20 } };
  const parsedCall = WireRequest.safeParse(callWithArgs);
  expect(parsedCall.success).toBe(true);
  if (parsedCall.success) expect(parsedCall.data as unknown).toEqual(callWithArgs);
  expect(WireReply.safeParse({ n: 99, ok: true, value: { active: true } }).success).toBe(true);
  // The event a plugin pushes to its other half: its own `kind` word, a payload it
  // chooses, and the instant it fired. A payload-less event rides as well.
  const pushed = { push: 'event', event: { type: 'pluginEvent', plugin: 'watcher', kind: 'log', payload: { line: 'ok' }, at: 1700000000000 } };
  const parsedPush = WirePush.safeParse(pushed);
  expect(parsedPush.success).toBe(true);
  if (parsedPush.success) expect(parsedPush.data as unknown).toEqual(pushed);
  expect(WirePush.safeParse({ push: 'event', event: { type: 'pluginEvent', plugin: 'canvas', kind: 'presence', at: 1700000000000 } }).success).toBe(true);
});

test('an inbox event keeps the landing shape and grows its notification kinds additively', () => {
  // The wagon-1 landing: no kind, no outcome — what a client that knows no notification
  // reads, and draws as the landing it always was.
  const landing = WirePush.safeParse({ push: 'event', event: { type: 'inbox', id: 's1', count: 1, key: 'result A' } });
  expect(landing.success).toBe(true);
  if (landing.success) expect((landing.data as { event: Record<string, unknown> }).event).not.toHaveProperty('kind');
  // The artifact's required set is the landing's own; the notification rides optional
  // fields only, so an old generated client keeps parsing the event.
  const document = JSON.parse(readFileSync(new URL('../../schema.json', import.meta.url), 'utf8')) as {
    $defs: { InboxEvent: { required: string[]; properties: Record<string, unknown> } };
  };
  expect(document.$defs.InboxEvent.required).toEqual(['type', 'id', 'count', 'key']);
  expect(Object.keys(document.$defs.InboxEvent.properties).sort()).toEqual(['count', 'id', 'key', 'kind', 'outcome', 'type']);
});

test('the live runs and the ask deadline ride optional fields only', () => {
  const document = JSON.parse(readFileSync(new URL('../../schema.json', import.meta.url), 'utf8')) as {
    $defs: Record<string, { required?: string[]; properties?: Record<string, unknown> }>;
  };
  // The live row is the exact shape the menu draws: its required facts, the optional
  // stamps around them, and the driver union that does not grow.
  expect(document.$defs.PipelineLiveRow!.required).toEqual(['sessionId', 'sourceKey', 'dedupeKey', 'startedAt']);
  expect(Object.keys(document.$defs.PipelineLiveRow!.properties!).sort()).toEqual(['agent', 'caughtUp', 'dedupeKey', 'deferrals', 'driver', 'recovered', 'sessionId', 'sourceKey', 'startedAt', 'title']);
  // The runs reply keeps its ledger field and grows `live` beside it, required by nothing.
  expect(document.$defs.OkReply!.required).toEqual(['n', 'ok']);
  expect(document.$defs.OkReply!.properties).toHaveProperty('runs');
  expect(document.$defs.OkReply!.properties).toHaveProperty('live');
  // An ask frame's deadline is additive: neither the event nor the read requires it.
  expect(document.$defs.AskEvent!.required ?? []).not.toContain('replyBy');
  expect(document.$defs.AskData!.required ?? []).not.toContain('replyBy');
  expect(document.$defs.AskEvent!.properties).toHaveProperty('replyBy');
  expect(document.$defs.AskData!.properties).toHaveProperty('replyBy');
  // The chat above an ask is additive too: an optional string array on both ask frames,
  // and the read's required set stays the plain kind/body/path/owner it was.
  for (const frame of ['AskEvent', 'AskData'] as const) {
    const def = document.$defs[frame]!;
    expect(def.required ?? []).not.toContain('above');
    expect(def.properties).toHaveProperty('above');
    expect(def.properties!.above).toMatchObject({ type: 'array', items: { type: 'string' } });
  }
  expect(document.$defs.AskData!.required).toEqual(['kind', 'body', 'path', 'owner']);
});

test("the hello reply grows the daemon's effective bindings beside the flip mark", () => {
  // The map is what the RUNNING daemon resolved at boot — every action the host and its
  // plugins bind, to the binding ids the person's config resolves it to (the `buildKeys`
  // truth a remote plugin's own hello carries for its keys, whole). Optional on the reply:
  // a client wired to an older daemon sees none and keeps its own reading of the settings
  // files, so nothing a wagon-1 client built breaks.
  const document = JSON.parse(readFileSync(new URL('../../schema.json', import.meta.url), 'utf8')) as {
    $defs: { OkReply: { required: string[]; properties: Record<string, unknown> } };
  };
  expect(document.$defs.OkReply.required).toEqual(['n', 'ok']);
  expect(document.$defs.OkReply.properties).toHaveProperty('keys');
  expect(document.$defs.OkReply.properties.keys).toEqual({
    type: 'object',
    propertyNames: { type: 'string' },
    additionalProperties: { type: 'array', items: { type: 'string' } },
  });
  // The frame rides as it always did; the map is beside it, never in its place.
  const plain = WireReply.safeParse(replies.hello!);
  expect(plain.success).toBe(true);
  if (plain.success) expect(plain.data as Record<string, unknown>).not.toHaveProperty('keys');
  const carried = WireReply.safeParse(replies['hello/keys']!);
  expect(carried.success).toBe(true);
  if (carried.success) expect(carried.data as unknown).toEqual(replies['hello/keys']);
});

test("the shapes the daemon already speaks are declared: closeChild, the loadedList reply and the snapshot's own keys", () => {
  // `closeChild` dispatches beside `stopChild` and has always crossed the socket; the
  // union names it now. Its `node` is a child's key ALWAYS — a stop's null means "every
  // child", a close has no such thing — and the artifact says so in its required keys.
  expect(WireRequest.safeParse({ op: 'closeChild', id: 's1', node: null }).success).toBe(false);
  const document = JSON.parse(readFileSync(new URL('../../schema.json', import.meta.url), 'utf8')) as {
    $defs: Record<string, { required?: string[]; properties?: Record<string, unknown> }>;
  };
  expect(document.$defs.CloseChildRequest!.required!.slice().sort()).toEqual(['id', 'node', 'op']);
  // The `loadedList` answer's list is the finders' reading whole, so the artifact lists
  // every row key the producer sends — a generated client's rows are the daemon's rows.
  expect(document.$defs.OkReply!.properties).toHaveProperty('list');
  expect(Object.keys(document.$defs.LoadedListData!.properties!).sort()).toEqual(['agents', 'skills']);
  expect(document.$defs.LoadedSkillRow!.required!.slice().sort()).toEqual(
    ['body', 'bytes', 'description', 'dir', 'files', 'hash', 'id', 'name', 'notes', 'path', 'plugin', 'shadowed', 'source', 'standing'].sort());
  expect(Object.keys(document.$defs.LoadedAgentRow!.properties!).sort()).toEqual(
    ['auto', 'body', 'description', 'hash', 'id', 'model', 'name', 'onAsk', 'params', 'path', 'skills', 'source', 'standing', 'tools', 'writes']);
  expect(document.$defs.LoadedAgentRow!.required!.slice().sort()).toEqual(
    ['auto', 'body', 'description', 'hash', 'id', 'name', 'onAsk', 'params', 'path', 'skills', 'source', 'standing', 'tools', 'writes'].sort());
  // The snapshot's recents ride beside `shellCwd`: what `/cd` completes against.
  expect(document.$defs.SnapData!.required ?? []).not.toContain('recentCwd');
  expect(document.$defs.SnapData!.properties).toHaveProperty('recentCwd');
  expect(document.$defs.SnapData!.properties!.recentCwd).toMatchObject({ type: 'array', items: { type: 'string' } });
  // Declaring the snapshot's truth surfaces the keys its producer already sends beside
  // that one — the image briefs of `images`, who wrote a queued line, and the engine
  // reply's own recents (`EngineState`): each was on the socket and in no declaration.
  expect(document.$defs.SnapData!.properties).toHaveProperty('imageBriefs');
  expect(document.$defs.QueuedData!.properties).toHaveProperty('by');
  expect(document.$defs.EngineState!.properties).toHaveProperty('recentCwd');
});

test("the tree node's rest marks and the close's last words are declared", () => {
  // The daemon passes the host's trees verbatim (`TreeNodeData`), and the host's own
  // reading carries the two rest marks the listings act on: `resting` — the idle child
  // whose last run ended with an answer it delivered, whom the listings fold — and
  // `failed` — the child whose last turn end was failed, whom they never fold. Both ride
  // optional: a tree from a brain that marks neither parses as it always did.
  const tree = {
    key: 'n1', label: 'review', kind: 'subagent', depth: 0, status: 'idle', latest: '',
    startedAt: null, until: null, below: 0, resting: true,
  };
  expect(WireRequest.safeParse({ op: 'snapshot', n: 1 }).success).toBe(true);
  const marked = { ...tree, failed: true };
  expect(WirePush.safeParse({ push: 'snapshot', snapshot: { conversations: [{ ...conversation, tree: [marked] }] } }).success).toBe(true);
  const document = JSON.parse(readFileSync(new URL('../../schema.json', import.meta.url), 'utf8')) as {
    $defs: { TreeNodeData: { required?: string[]; properties?: Record<string, unknown> } };
  };
  expect(document.$defs.TreeNodeData!.properties).toHaveProperty('resting');
  expect(document.$defs.TreeNodeData!.properties).toHaveProperty('failed');
  for (const key of ['resting', 'failed']) {
    expect(document.$defs.TreeNodeData!.properties![key]).toMatchObject({ type: 'boolean' });
    expect(document.$defs.TreeNodeData!.required ?? []).not.toContain(key);
  }
  // `closeChild`'s answer for a failed child carries `said` — the close's last-words line
  // the host's own reply type holds — optional beside the plain `ok`, so a reply from a
  // brain that says nothing keeps parsing.
  expect(WireReply.safeParse({ n: 1, ok: true, said: '«review» closed — last said: the report' }).success).toBe(true);
  const reply = JSON.parse(readFileSync(new URL('../../schema.json', import.meta.url), 'utf8')) as {
    $defs: { OkReply: { required?: string[]; properties?: Record<string, unknown> } };
  };
  expect(reply.$defs.OkReply!.properties).toHaveProperty('said');
  expect(reply.$defs.OkReply!.properties!.said).toMatchObject({ type: 'string' });
  expect(reply.$defs.OkReply!.required).toEqual(['n', 'ok']);
});

test("the listing verb's request and the completer's words on the reply are declared", () => {
  // `completePath` is the read-only seam the `/cd` and shell-mode completers read a
  // directory through: the request carries the conversation (its shell cwd is the
  // daemon's) and the word as typed; the reply is the completer's candidates and row
  // names beside the directory they are relative to. All of it rides optional keys of
  // the one ok reply, so nothing a wagon-1 client reads changes.
  const document = JSON.parse(readFileSync(new URL('../../schema.json', import.meta.url), 'utf8')) as {
    $defs: Record<string, { required?: string[]; properties?: Record<string, unknown> }>;
  };
  expect(document.$defs.CompletePathRequest!.required!.slice().sort()).toEqual(['id', 'op', 'word']);
  expect(document.$defs.CompletePathRequest!.properties).toHaveProperty('dirsOnly');
  expect(document.$defs.OkReply!.required).toEqual(['n', 'ok']);
  expect(document.$defs.OkReply!.properties).toHaveProperty('candidates');
  expect(document.$defs.OkReply!.properties!.names).toMatchObject({
    type: 'object',
    propertyNames: { type: 'string' },
    additionalProperties: { type: 'string' },
  });
});

test("the /skill family's verbs, and the three fate words their replies grow, are declared", () => {
  // The person's `/skill <name> [text]` on the daemon: the request names the conversation
  // and the skill, with the person's text beside it (absent is the host's own default).
  // The two record writes are verbs of their own — the skill's (nothing is sent) and the
  // agent file's, the trust record `recordAgentStart` keeps — so a face holds no record.
  const document = JSON.parse(readFileSync(new URL('../../schema.json', import.meta.url), 'utf8')) as {
    $defs: Record<string, { required?: string[]; properties?: Record<string, unknown> }>;
  };
  expect(document.$defs.SkillLoadRequest!.required!.slice().sort()).toEqual(['id', 'name', 'op']);
  expect(document.$defs.SkillLoadRequest!.properties).toHaveProperty('text');
  expect(document.$defs.SkillTrustRequest!.required!.slice().sort()).toEqual(['id', 'name', 'op']);
  expect(document.$defs.AgentTrustRequest!.required!.slice().sort()).toEqual(['id', 'name', 'op']);
  // The record's binding to the bytes the person was shown: `hash` is the content the
  // ask stood on (or the bytes a start ran) — optional and additive, so a face from
  // before it keeps speaking and only the ask window narrows to the round trip.
  expect(document.$defs.AgentTrustRequest!.properties).toHaveProperty('hash');
  // The reply's three fate words are additive and optional: the load sent its message,
  // the y/n went out and waits for the person's answer, or the note the host's own words
  // carry. The ok reply's required set stays the plain `n`/`ok`, so a client built from
  // the baseline keeps parsing it.
  expect(document.$defs.OkReply!.required).toEqual(['n', 'ok']);
  expect(document.$defs.OkReply!.properties).toHaveProperty('sent');
  expect(document.$defs.OkReply!.properties).toHaveProperty('asked');
  expect(document.$defs.OkReply!.properties).toHaveProperty('note');
  // The frames ride as the family sends them; a refusal keeps the plain `ok:false` +
  // `error` of every other verb, carrying the host's own words.
  expect(WireReply.safeParse({ n: 102, ok: false, error: 'no skill named nothing — /skill lists them' }).success).toBe(true);
});

test("the /plugins family's verbs and the reply keys they grow are declared", () => {
  // The person's `plugins ls|trust|remove` over the plugin registry, on the daemon: the
  // registry is the brain's state and a face names a plugin. `pluginList` is read-only
  // and answers the listing the CLI draws; `pluginTrust` writes the person's record (the
  // CLI's `trust`, `yes` its `--yes`); `pluginRemove` is the CLI's `remove`. The
  // registry's own words ride the reply — never a face's own.
  const document = JSON.parse(readFileSync(new URL('../../schema.json', import.meta.url), 'utf8')) as {
    $defs: Record<string, { required?: string[]; properties?: Record<string, unknown> }>;
  };
  expect(document.$defs.PluginListRequest!.required!.slice().sort()).toEqual(['op']);
  expect(document.$defs.PluginTrustRequest!.required!.slice().sort()).toEqual(['name', 'op']);
  expect(document.$defs.PluginRemoveRequest!.required!.slice().sort()).toEqual(['name', 'op']);
  // `yes` is additive and optional: a face from before it keeps speaking, and the CLI's
  // confirm question still has its second call.
  expect(document.$defs.PluginTrustRequest!.properties).toHaveProperty('yes');
  // The listing's rows: the CLI's own line beside the name and version a face acts on.
  expect(document.$defs.PluginListRow!.required!.slice().sort()).toEqual(['line', 'name', 'version']);
  expect(document.$defs.OkReply!.required).toEqual(['n', 'ok']);
  expect(document.$defs.OkReply!.properties).toHaveProperty('plugins');
  expect(document.$defs.OkReply!.properties).toHaveProperty('lines');
  // The retarget refusal carries both places under `confirm`, the words reserved for
  // the ask the y/n answers; a plain refusal stays the usual `ok:false` + `error`.
  expect(document.$defs.RefusedReply!.properties).toHaveProperty('confirm');
  expect(WireReply.safeParse({ n: 107, ok: false, error: "plugin 'x' was trusted at /a; its link now leads to /b", confirm: { was: '/a', now: '/b' } }).success).toBe(true);
});

test("the /export verb's request is declared, and its reply rides the keys already there", () => {
  // The person's `/export [path]` on the daemon: the request names the session and,
  // optionally, the path the person typed. The deed is the daemon's — the journal read and
  // the document written (0600, `wx`, never over) where the machine's files are — and the
  // reply carries the host's own words on the one ok reply, a refusal staying the plain
  // `ok:false` + `error` of every other verb. Nothing grows: a client that knows neither
  // field keeps parsing every reply.
  const document = JSON.parse(readFileSync(new URL('../../schema.json', import.meta.url), 'utf8')) as {
    $defs: Record<string, { required?: string[]; properties?: Record<string, unknown> }>;
  };
  expect(document.$defs.ExportSessionRequest!.required!.slice().sort()).toEqual(['id', 'op']);
  expect(document.$defs.ExportSessionRequest!.properties).toHaveProperty('path');
  expect(document.$defs.OkReply!.required).toEqual(['n', 'ok']);
  expect(document.$defs.OkReply!.properties).toHaveProperty('note');
  expect(WireReply.safeParse({ n: 110, ok: false, error: '/export: already exists, not overwritten — ~/session-x.md' }).success).toBe(true);
});

test("the /usage verb's request is declared, and its reply carries the body as the chat draws it", () => {
  // The person's `/usage [export|all|days:N|since:DATE]`: the report body over the
  // session's usage home, composed on the daemon from one home with the chat's own
  // command (`src/assistant/usage-command.ts`) — the live line over the day / session /
  // model tables, or the day × model block alone under `export`. Read-only: it runs no
  // turn and writes nothing. The reply carries the body as the LINES the chat draws
  // (`lines`, the `pluginList` key) and whole (`value`; the local client's read); the two
  // are one text, never two assemblies. A refusal stays the plain `ok:false` + `error`.
  const document = JSON.parse(readFileSync(new URL('../../schema.json', import.meta.url), 'utf8')) as {
    $defs: Record<string, { required?: string[]; properties?: Record<string, unknown> }>;
  };
  expect(document.$defs.UsageRequest!.required!.slice().sort()).toEqual(['id', 'op']);
  expect(document.$defs.UsageRequest!.properties).toHaveProperty('arg');
  expect(document.$defs.OkReply!.required).toEqual(['n', 'ok']);
  expect(document.$defs.OkReply!.properties).toHaveProperty('lines');
  expect(document.$defs.OkReply!.properties).toHaveProperty('value');
  // The body's two shapings are one text: what a face draws as rows is what the chat's
  // note holds.
  expect(replies['usage/drawn']!.lines as string[]).toEqual((replies['usage/drawn']!.value as string).split('\n'));
  expect(WireReply.safeParse({ n: 112, ok: false, error: 'usage: no live conversation s1' }).success).toBe(true);
});

test("a terminal !! upload requires the run's result; a client that cannot say how it ended is refused", () => {
  const base = { recording: 'hi\n', argv: ['echo hi'] };
  expect(WireRequest.safeParse({ op: 'recordInteractive', id: 's1', record: { ...base, result: { code: 0 } } }).success).toBe(true);
  const refused = WireRequest.safeParse({ op: 'recordInteractive', id: 's1', record: base });
  expect(refused.success).toBe(false);
});

test('the auto-mode verb takes only the three modes the picker cycles, and the schema refuses another', () => {
  for (const mode of ['ask', 'reads', 'all']) {
    expect(WireRequest.safeParse({ op: 'setAutoMode', id: 's1', mode }).success).toBe(true);
  }
  const refused = WireRequest.safeParse({ op: 'setAutoMode', id: 's1', mode: 'everything' });
  expect(refused.success).toBe(false);
  // The engine read names the same closed set: a mode the chat cannot draw is not state.
  const engine = replies.engine!.engine as { autoMode: string };
  expect(WireReply.safeParse({ ...replies.engine!, engine: { ...engine, autoMode: 'everything' } }).success).toBe(false);
});

test('the lifecycle verbs carry only the kinds they know, and a fork answers the row it made', () => {
  for (const kind of ['park', 'clear']) {
    expect(WireRequest.safeParse({ op: 'close', id: 's1', kind }).success).toBe(true);
  }
  // A session has no parent: the kind is not a close the wire carries.
  for (const kind of ['exit', 'parent']) {
    expect(WireRequest.safeParse({ op: 'close', id: 's1', kind }).success).toBe(false);
  }
  for (const kind of ['fork', 'btw']) {
    expect(WireRequest.safeParse({ op: 'fork', id: 's1', kind }).success).toBe(true);
  }
  expect(WireRequest.safeParse({ op: 'fork', id: 's1', kind: 'clear' }).success).toBe(false);
  // A fork's answer names the row it made by id alone; its exact shape is pinned at the
  // verbs that send it (the local door and the daemon rig), not from this file's literal.
  expect(WireReply.safeParse(replies.fork!).success).toBe(true);
});

test("the engine state the wire carries names no environment, and the plan's statuses are the plan's own", () => {
  const document = JSON.parse(readFileSync(new URL('../../schema.json', import.meta.url), 'utf8')) as {
    $defs: { EngineState: { properties: Record<string, unknown> }; TodoItem: { properties: { status: { enum: string[] } } } };
  };
  // *The* env-free pin at the schema level: the state a status line may read carries the
  // shell's directory and where it has been, never its environment, under any spelling.
  expect(Object.keys(document.$defs.EngineState.properties).sort()).toEqual(['autoMode', 'plan', 'prompts', 'queue', 'recentCwd', 'shellCwd']);
  expect(Object.keys(document.$defs.EngineState.properties).some((k) => /env/i.test(k))).toBe(false);
  expect(document.$defs.TodoItem.properties.status.enum).toEqual(['pending', 'in_progress', 'done']);
});

test("the only environment on the wire is the shell world a terminal's !! runs in", () => {
  const document = JSON.parse(readFileSync(new URL('../../schema.json', import.meta.url), 'utf8')) as Record<string, unknown>;
  // Scan the whole artifact, not one named def: a second op or def that grew an env-shaped
  // property fails here without being named in the source.
  const hits = envPaths(document);
  expect(hits.sort()).toEqual(['$.$defs.OkReply.properties.shellEnv', '$.$defs.ShellWorld.properties.env']);
  const defs = document.$defs as Record<string, { properties?: Record<string, unknown> }>;
  expect(Object.keys(defs.ShellWorld!.properties!).sort()).toEqual(['cwd', 'env']);
  // The tree's shell row and the jobs list are ONE definition, so they cannot drift.
  expect(defs).not.toHaveProperty('JobRow');
  expect(Object.keys(defs.ShellData!.properties!)).toEqual(expect.arrayContaining(['id', 'command', 'state', 'running', 'ms', 'lines', 'owner']));
});

// Every PROPERTY path whose name looks like an environment, anywhere in the artifact.
// A definition's own name (`ShellEnvRequest`) is not a property: only keys under a
// `properties` map count, so a request that merely mentions the world by name is fine.
function envPaths(value: unknown, at = '$'): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => envPaths(v, `${at}[${i}]`));
  if (!value || typeof value !== 'object') return [];
  const out: string[] = [];
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const here = `${at}.${key}`;
    if (key === 'properties' && child && typeof child === 'object' && !Array.isArray(child)) {
      for (const prop of Object.keys(child as Record<string, unknown>)) {
        if (/env/i.test(prop)) out.push(`${here}.${prop}`);
      }
    }
    out.push(...envPaths(child, here));
  }
  return out;
}

test('the checked-in schema.json is what gen produces from the source', () => {
  const generated = renderSchema();
  expect(renderSchema()).toBe(generated);
  const checkedIn = readFileSync(new URL('../../schema.json', import.meta.url), 'utf8');
  expect(checkedIn).toBe(generated);
  const document = JSON.parse(generated) as { version?: unknown };
  expect(document.version).toBe(WIRE_V);
});

test(`the wire-${WIRE_V} baseline gates the artifact to additive-only growth`, () => {
  // The dialect's freeze point — the artifact as the dialect opened; re-frozen deliberately
  // at a dialect bump. Within one dialect number the checked-in schema only grows, so a
  // consumer pinned to the frozen baseline never breaks.
  const baseline = JSON.parse(readFileSync(new URL(`./wire-${WIRE_V}-baseline.json`, import.meta.url), 'utf8'));
  const checkedIn = JSON.parse(readFileSync(new URL('../../schema.json', import.meta.url), 'utf8'));
  expect(breakingDiff(baseline, checkedIn)).toEqual([]);
  // Control: the gate detects breakage by construction — the bus's `value` made required
  // is a breaking change it must report.
  const tampered = structuredClone(checkedIn) as { $defs: { OkReply: { required: string[] } } };
  tampered.$defs.OkReply.required.push('value');
  expect(breakingDiff(baseline, tampered).length).toBeGreaterThan(0);
});

test('a dialect-1 baseline is history, never the gate of the current dialect', () => {
  // The dialect bump is the deliberate migration that lets a breaking change through: the
  // dialect-1 artifact keeps what dialect 1 said and the current artifact is not required
  // to be compatible with it.
  const old = JSON.parse(readFileSync(new URL('./wire-1-baseline.json', import.meta.url), 'utf8')) as { version?: unknown };
  expect(old.version).toBe(1);
  const checkedIn = JSON.parse(readFileSync(new URL('../../schema.json', import.meta.url), 'utf8'));
  expect(breakingDiff(old, checkedIn).length).toBeGreaterThan(0);
});

test("the package version's major matches the wire dialect", () => {
  const major = Number(pkg.version.split('.')[0]);
  expect(major).toBe(WIRE_V);
  expect(wireSchemas.request).toBe(WireRequest);
  expect(wireSchemas.reply).toBe(WireReply);
  expect(wireSchemas.push).toBe(WirePush);
});

test('the package ships every file its exports name', () => {
  // `files` is what the tarball holds; an export target outside it resolves in the
  // checkout and fails for the person who installed the package.
  const targets = [
    pkg.exports['.'].bun,
    pkg.exports['.'].types,
    pkg.exports['.'].default,
    pkg.exports['./schema.json'],
  ];
  for (const target of targets) {
    const path = target.replace(/^\.\//, '');
    const covered = pkg.files.some((entry) => !entry.startsWith('!') && (path === entry || path.startsWith(`${entry}/`)));
    expect({ target, covered }).toEqual({ target, covered: true });
  }
  expect(pkg.files).toContain('!src/**/__tests__');
});


// The op names a request schema offers, read from its JSON Schema: each union member is
// a `$ref` to a named definition whose `op` property carries the verb.
function opNamesOf(schema: z.ZodType): string[] {
  const json = z.toJSONSchema(schema) as JsonSchema;
  const root = resolve(json, json);
  const variants = (root.oneOf ?? root.anyOf ?? []) as JsonSchema[];
  return variants
    .map((variant) => resolve(variant, json).properties?.op?.const)
    .filter((op): op is string => typeof op === 'string')
    .sort();
}

interface JsonSchema {
  $ref?: string;
  oneOf?: unknown[];
  anyOf?: unknown[];
  properties?: Record<string, { const?: unknown } | undefined>;
  $defs?: Record<string, JsonSchema>;
}

function resolve(schema: JsonSchema, document: JsonSchema): JsonSchema {
  if (!schema.$ref) return schema;
  const name = schema.$ref.split('/').pop() ?? '';
  return document.$defs?.[name] ?? schema;
}
