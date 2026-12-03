// The contract-v1 snapshot an external watcher reads: the tree with a root row for the
// chat itself, the time each node's status began, and no secret in any string.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Outcome, TreeNode } from '../conversation-types.ts';
import type { Conversation } from '../conversation.ts';
import { buildSecretSet, setActiveSecrets } from '../secrets.ts';
import { closeSession, newSessionId, pruneSessions, SESSION_VERSION } from '../sessions.ts';
import { buildStateFile, removeStateFile, startStateFiles, stateInputOf, stateStamp, stateSources } from '../state-file.ts';
import type { StateFileInput, StateFileV1, StateStamps } from '../state-file.ts';

const dirs: string[] = [];
const writers: Array<{ stop(): void }> = [];
const tmp = () => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-state-'))); dirs.push(d); return d; };
const writer = (opts: Parameters<typeof startStateFiles>[0]) => { const w = startStateFiles(opts); writers.push(w); return w; };
const read = (file: string): Record<string, unknown> => JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;

const node = (key: string, over: Partial<TreeNode> = {}): TreeNode => ({
  key, label: key, kind: 'subagent', depth: 1, status: 'working', latest: '', startedAt: 0, until: null, below: 0, ...over,
});

// A saved session as the host writes one, as much of it as `loadSession` reads.
const session = (dir: string, id: string, updatedAt: string): void => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ version: SESSION_VERSION, id, title: 'a chat', createdAt: updatedAt, updatedAt, messages: [], api: [] }));
};
const stateFile = (dir: string, id: string, status = 'idle'): string => {
  const file = path.join(dir, `${id}.state.json`);
  fs.writeFileSync(file, JSON.stringify({ version: 1, id, status }));
  return file;
};

const input = (over: Partial<StateFileInput> = {}): StateFileInput => ({
  id: 'ses-1',
  project: '/tmp/project',
  title: 'a chat',
  status: 'working',
  updatedAt: 1000,
  pid: 1,
  own: { status: 'idle', latest: '', answered: false },
  nodes: [],
  ...over,
});

// A conversation as `stateInputOf` reads one — only the fields it touches, the rest of a
// real conversation never reached by a snapshot.
const conv = (id: string, over: Partial<Record<string, unknown>> = {}): Conversation =>
  ({ kind: 'session', closed: false, sessionId: id, currentProject: () => null, title: id, status: 'idle', confirm: null, question: null, parentAsk: undefined, tree: () => [], ...over }) as unknown as Conversation;

afterEach(() => {
  for (const w of writers.splice(0)) w.stop();
  setActiveSecrets(null);
  for (const d of dirs.splice(0)) { try { fs.chmodSync(d, 0o700); } catch { /* removed already */ } fs.rmSync(d, { recursive: true, force: true }); }
});

test('a snapshot mirrors the tree under a root row for the chat itself', () => {
  const file = buildStateFile(
    input({ own: { status: 'working', latest: 'writing', answered: false }, nodes: [node('a', { label: 'maker', status: 'working', depth: 1 })], pid: 4242 }),
    new Map(),
    9000,
  );
  expect(file.version).toBe(1);
  expect(file.tree[0]).toMatchObject({ key: 'root', kind: 'chat', label: 'you', depth: 0, status: 'working', latest: 'writing' });
  expect(file.tree[1]).toMatchObject({ key: 'a', label: 'maker', status: 'working', depth: 1, until: null });
  expect(file.pid).toBe(4242);
  // The moment of the snapshot is the clock's, never the session's own last change.
  expect(file.writtenAt).toBe(new Date(9000).toISOString());
  expect(file.updatedAt).toBe(new Date(1000).toISOString());
});

test('an outcome rides the snapshot as a new field; version stays 1 and every old field is untouched', () => {
  const at = new Date(7000).toISOString();
  const file = buildStateFile(
    input({
      own: { status: 'idle', latest: '', answered: false },
      nodes: [node('a', { label: 'maker' })],
      outcome: { status: 'done', artifact: '!123', summary: 'shipped it', at },
    }),
    new Map(),
    9000,
  );
  // The declaration is the session's own field, in the SAME shape the session file holds.
  expect(file.outcome).toEqual({ status: 'done', artifact: '!123', summary: 'shipped it', at });
  // Contract v1 grows by an optional field only: the version and every old field are what a
  // reader that knows nothing of an outcome already reads.
  expect(file.version).toBe(1);
  expect(file).toMatchObject({
    id: 'ses-1',
    project: '/tmp/project',
    title: 'a chat',
    pid: 1,
    status: 'working',
    writtenAt: new Date(9000).toISOString(),
    updatedAt: new Date(1000).toISOString(),
  });
  expect(file.tree[0]).toMatchObject({ key: 'root', kind: 'chat', label: 'you', depth: 0, status: 'idle' });
  expect(file.tree[1]).toMatchObject({ key: 'a', label: 'maker', status: 'working', depth: 1 });
});

test('no outcome — the field is absent, byte-shape compatible with a reader that knows nothing of it', () => {
  const file = buildStateFile(input(), new Map(), 9000);
  // Not `null` and not an empty object: the key is not there at all, so a reader that never
  // heard of an outcome reads exactly the value it always read.
  expect('outcome' in file).toBe(false);
  expect(JSON.stringify(file)).not.toContain('outcome');
});

test('an empty value in a declaration is left out of the mirror, the rule a declaration is held to', () => {
  const at = new Date(7000).toISOString();
  const file = buildStateFile(input({ outcome: { status: 'done', artifact: '', summary: '', at } }), new Map(), 9000);
  // `outcomeInput` drops an empty line before a declaration is kept (outcome.ts); the
  // mirror drops it the same way, so one declaration reads one way through every path.
  expect(file.outcome).toEqual({ status: 'done', at });
});

test("stateInputOf carries the conversation's own outcome into the mirror input", () => {
  const outcome: Outcome = { status: 'done', artifact: '!123', summary: 'shipped it', at: new Date(7000).toISOString() };
  // The hop from the conversation to the mirror input is its own spread: a mistake there is
  // otherwise caught only at rig cost.
  expect(stateInputOf(conv('ses-9', { outcome }), 'working', 7, 1000).outcome).toBe(outcome);
  expect('outcome' in stateInputOf(conv('ses-9'), 'working', 7, 1000)).toBe(false);
});

test('a delayed node carries its until as a ms epoch', () => {
  const file = buildStateFile(input({ nodes: [node('a', { status: 'delayed', until: 5000 })] }), new Map(), 1000);
  expect(file.tree[1]).toMatchObject({ status: 'delayed', until: 5000 });
});

test('a node keeps the time its status began across snapshots', () => {
  const stamps: StateStamps = new Map();
  const first = buildStateFile(input({ nodes: [node('a', { status: 'waiting' })] }), stamps, 1000);
  const second = buildStateFile(input({ nodes: [node('a', { status: 'waiting' })] }), stamps, 5000);
  const changed = buildStateFile(input({ nodes: [node('a', { status: 'working' })] }), stamps, 9000);
  expect(second.tree[1]!.at).toBe(first.tree[1]!.at);
  expect(first.tree[1]!.at).toBe(new Date(1000).toISOString());
  expect(changed.tree[1]!.at).toBe(new Date(9000).toISOString());
});

test('a shell node carries the four fields of its job', () => {
  const file = buildStateFile(
    input({ nodes: [node('job:sh-1', { kind: 'shell', status: 'idle', answered: true, shell: { id: 'sh-1', command: 'bun test', state: 'exited 0', running: false, ms: 1200, lines: 7 } })] }),
    new Map(),
    1000,
  );
  expect(file.tree[1]).toMatchObject({ kind: 'shell', answered: true, shell: { command: 'bun test', lines: 7, running: false, state: 'exited 0' } });
});

test('labels, latest text and commands are redacted', () => {
  const token = 'TESTTOKEN-1234567890';
  setActiveSecrets(buildSecretSet({}, { TEST_TOKEN: token }));
  const at = new Date(6000).toISOString();
  const file = buildStateFile(
    input({
      project: `/Users/me/${token}`,
      title: `chat about ${token}`,
      own: { status: 'working', latest: `running ${token}`, answered: false },
      nodes: [
        node('a', { label: `maker ${token}`, status: 'working', latest: `read ${token}` }),
        node('job:sh-1', {
          kind: 'shell',
          label: 'sh-1',
          shell: { id: 'sh-1', command: `echo ${token}`, state: `killed ${token}`, running: false, ms: 1, lines: 1 },
        }),
      ],
      outcome: { status: 'done', artifact: `!${token}`, summary: `shipped ${token}`, at },
    }),
    new Map(),
    1000,
  );
  const json = JSON.stringify(file);
  expect(json).not.toContain(token);
  expect(json).toContain('‹secret');
  // Every string in the file is redacted, the session's own project path included — and the
  // declaration's own two lines, which the model wrote, are strings like any other.
  expect(file.project).toBe('/Users/me/‹secret TEST_TOKEN›');
  expect(file.outcome).toEqual({ status: 'done', artifact: '!‹secret TEST_TOKEN›', summary: 'shipped ‹secret TEST_TOKEN›', at });
});

test('stateStamp re-stamps only when the status changes', () => {
  const stamps: StateStamps = new Map();
  expect(stateStamp(stamps, 'a', 'working', 1000)).toBe(new Date(1000).toISOString());
  expect(stateStamp(stamps, 'a', 'working', 2000)).toBe(new Date(1000).toISOString());
  expect(stateStamp(stamps, 'a', 'waiting', 3000)).toBe(new Date(3000).toISOString());
  expect(stateStamp(stamps, 'b', 'idle', 4000)).toBe(new Date(4000).toISOString());
});

// ---- the writer: a mirror of each live session, beside its session file ----

test('one conversation whose snapshot cannot be built is skipped, never stopping the others, and its mirror goes', () => {
  const dir = tmp();
  const a = conv('ses-a');
  const b = conv('ses-b');
  let broken = false;
  // `statusOf` is read lazily, inside the source call, as the registry's own is: a throw
  // there must cost that conversation alone.
  const source = {
    live: () => [a, b],
    statusOf: (id: string): StateFileV1['status'] | null => {
      if (broken && id === 'ses-b') throw new Error('boom');
      return 'idle';
    },
  };
  const w = writer({ dir, sources: stateSources(source, 7, () => 1000) });
  w.flushNow();
  const bFile = path.join(dir, 'ses-b.state.json');
  expect(read(path.join(dir, 'ses-a.state.json'))).toMatchObject({ id: 'ses-a', pid: 7 });
  expect(fs.existsSync(bFile)).toBe(true);

  // b's snapshot can no longer be built. A conversation absent from the sources is one
  // that left, so its file goes; a's keeps being written, and a's alone.
  broken = true;
  expect(() => w.flushNow()).not.toThrow();
  expect(fs.existsSync(bFile)).toBe(false);
  expect(fs.readdirSync(dir)).toEqual(['ses-a.state.json']);
});

test('a state file is written only when the snapshot changes', () => {
  const dir = tmp();
  let source = input({ status: 'working' });
  let clock = 1000;
  const w = writer({ dir, sources: () => [source], now: () => ++clock });
  const file = path.join(dir, 'ses-1.state.json');

  w.flushNow();
  const first = fs.readFileSync(file, 'utf8');
  expect(read(file)).toMatchObject({ version: 1, id: 'ses-1', status: 'working' });

  // The clock moved, the session did not: the file is left as it is.
  w.flushNow();
  expect(fs.readFileSync(file, 'utf8')).toBe(first);

  // A changed session is a new snapshot.
  source = input({ status: 'waiting' });
  w.flushNow();
  const second = fs.readFileSync(file, 'utf8');
  expect(second).not.toBe(first);
  expect(read(file)).toMatchObject({ version: 1, id: 'ses-1', status: 'waiting' });
});

test('an outcome appearing or changing is a change worth a write', () => {
  const dir = tmp();
  let source = input();
  let clock = 1000;
  const w = writer({ dir, sources: () => [source], now: () => ++clock });
  const file = path.join(dir, 'ses-1.state.json');

  w.flushNow();
  const first = fs.readFileSync(file, 'utf8');
  expect('outcome' in read(file)).toBe(false);

  // A declaration appears: the snapshot changed, so the file is rewritten with the field.
  const at = new Date(2000).toISOString();
  source = input({ outcome: { status: 'done', artifact: '!123', at } });
  w.flushNow();
  const second = fs.readFileSync(file, 'utf8');
  expect(second).not.toBe(first);
  expect(read(file)).toMatchObject({ version: 1, outcome: { status: 'done', artifact: '!123', at } });

  // The clock moved, the declaration did not: nothing is written.
  w.flushNow();
  expect(fs.readFileSync(file, 'utf8')).toBe(second);

  // The last declaration wins, and that too is a change.
  const later = new Date(3000).toISOString();
  source = input({ outcome: { status: 'failed', summary: 'npm login refused', at: later } });
  w.flushNow();
  const third = fs.readFileSync(file, 'utf8');
  expect(third).not.toBe(second);
  expect(read(file)).toMatchObject({ version: 1, outcome: { status: 'failed', summary: 'npm login refused', at: later } });
});

test('a session that leaves is its state file removed', () => {
  const dir = tmp();
  let sources = [input({ id: 'ses-1' }), input({ id: 'ses-2' })];
  const w = writer({ dir, sources: () => sources, now: () => 1000 });
  w.flushNow();
  expect(fs.existsSync(path.join(dir, 'ses-1.state.json'))).toBe(true);
  expect(fs.existsSync(path.join(dir, 'ses-2.state.json'))).toBe(true);

  sources = [input({ id: 'ses-1' })];
  w.flushNow();
  expect(fs.existsSync(path.join(dir, 'ses-1.state.json'))).toBe(true);
  expect(fs.existsSync(path.join(dir, 'ses-2.state.json'))).toBe(false);
  expect(fs.readdirSync(dir)).toEqual(['ses-1.state.json']);
});

test('the file is written atomically at 0600', () => {
  const dir = tmp();
  const w = writer({ dir, sources: () => [input()], now: () => 1000 });
  w.flushNow();
  const file = path.join(dir, 'ses-1.state.json');
  expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  // What a reader can see is the finished file: the temporary it was written to is gone.
  expect(fs.readdirSync(dir)).toEqual(['ses-1.state.json']);
  expect(() => read(file)).not.toThrow();
});

test('no sessions dir means no writes', () => {
  const w = writer({ dir: null, sources: () => [input()], now: () => 1000 });
  expect(() => w.flushNow()).not.toThrow();
  // With no directory there is nowhere to write — the working directory is no fallback.
  expect(fs.existsSync(path.join(process.cwd(), 'ses-1.state.json'))).toBe(false);
});

test('a failing write never throws out of the tick', () => {
  const dir = tmp();
  fs.chmodSync(dir, 0o500);
  const w = writer({ dir, sources: () => [input()], now: () => 1000 });
  expect(() => w.flushNow()).not.toThrow();
  expect(fs.readdirSync(dir)).toEqual([]);
  expect(() => removeStateFile(dir, 'ses-1')).not.toThrow();
});

test('the session\'s own last change is the moment its state changed, not the tick', () => {
  const dir = tmp();
  const file = path.join(dir, 'ses-1.state.json');
  // What the chat hands the writer: the session's last change read as the moment of the
  // snapshot, since a snapshot reaches the file only when it changed.
  let tick = 1000;
  const clock = () => tick;
  let status: StateFileV1['status'] = 'working';
  const w = writer({ dir, sources: () => [input({ status, updatedAt: clock() })], now: clock });

  w.flushNow();
  const first = fs.readFileSync(file, 'utf8');
  expect(read(file).updatedAt).toBe(new Date(1000).toISOString());

  // Every tick moves both times, the session itself did not change: nothing is written.
  tick = 5000;
  w.flushNow();
  tick = 6000;
  w.flushNow();
  expect(fs.readFileSync(file, 'utf8')).toBe(first);

  // A changed session is a new snapshot, stamped with the moment it changed.
  status = 'waiting';
  tick = 9000;
  w.flushNow();
  expect(read(file)).toMatchObject({ status: 'waiting', updatedAt: new Date(9000).toISOString() });
});

test('each session\'s state file is written beside its own session file', () => {
  const dir = tmp();
  const homeA = path.join(dir, 'a');
  const homeB = path.join(dir, 'b');
  const w = writer({
    dir,
    sources: () => [
      input({ id: 'ses-a' }),
      input({ id: 'ses-b', status: 'waiting' }),
    ],
    dirOf: (i) => (i.id === 'ses-a' ? homeA : homeB),
    now: () => 1000,
  });
  w.flushNow();
  // A directory of a session that has not been saved yet is made for its file.
  expect(read(path.join(homeA, 'ses-a.state.json'))).toMatchObject({ id: 'ses-a' });
  expect(read(path.join(homeB, 'ses-b.state.json'))).toMatchObject({ id: 'ses-b', status: 'waiting' });
  expect(fs.readdirSync(dir).sort()).toEqual(['a', 'b']);
});

test('a session moved to another project takes its state file along', () => {
  const dir = tmp();
  const homeA = path.join(dir, 'a');
  const homeB = path.join(dir, 'b');
  let home = homeA;
  const w = writer({
    dir,
    sources: () => [input({ id: 'ses-a' })],
    dirOf: () => home,
    now: () => 1000,
  });
  w.flushNow();
  const moved = path.join(homeB, 'ses-a.state.json');
  expect(fs.existsSync(path.join(homeA, 'ses-a.state.json'))).toBe(true);

  // The picker's `^p` moves the session — and its mirror follows, though nothing about the
  // snapshot itself changed, leaving nothing behind in the directory it left.
  home = homeB;
  w.flushNow();
  expect(read(moved)).toMatchObject({ id: 'ses-a' });
  expect(fs.existsSync(path.join(homeA, 'ses-a.state.json'))).toBe(false);
});

test('a session with no directory keeps no state file', () => {
  const dir = tmp();
  const home = path.join(dir, 'a');
  let place: string | null = home;
  const w = writer({
    dir,
    sources: () => [input({ id: 'ses-a' })],
    dirOf: () => place,
    now: () => 1000,
  });
  w.flushNow();
  expect(fs.existsSync(path.join(home, 'ses-a.state.json'))).toBe(true);

  place = null;
  w.flushNow();
  expect(fs.existsSync(path.join(home, 'ses-a.state.json'))).toBe(false);
});

// ---- the session lifecycle: a state file goes with the session it mirrors ----

test('closing a session takes its state file with it', () => {
  const dir = tmp();
  const id = newSessionId();
  session(dir, id, new Date(1000).toISOString());
  const state = stateFile(dir, id, 'waiting');
  expect(fs.existsSync(state)).toBe(true);

  closeSession(dir, id);
  // The session's own file stays — `/clear` keeps it for `/resume` — and the mirror goes.
  expect(fs.existsSync(path.join(dir, `${id}.json`))).toBe(true);
  expect(fs.existsSync(state)).toBe(false);
});

test('pruning old sessions takes their state files with them', () => {
  const dir = tmp();
  const old = newSessionId(new Date(1000));
  const recent = newSessionId(new Date(2000));
  session(dir, old, new Date(1000).toISOString());
  session(dir, recent, new Date(2000).toISOString());
  const oldState = stateFile(dir, old);
  const recentState = stateFile(dir, recent);

  expect(pruneSessions(dir, 1)).toBe(1);
  expect(fs.existsSync(oldState)).toBe(false);
  expect(fs.existsSync(recentState)).toBe(true);
});
