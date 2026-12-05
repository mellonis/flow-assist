// What a kill of the daemon would end — the `serve --stop`/`--restart` guard's words
// (`src/server/busy-work.ts`). Pure over the state it is handed: `busyFacts` names which
// of the daemon's live rows a kill would end, `workInFlight` says them. An idle hub
// answers `[]` — a kill ends nothing running — and every thing a kill ends adds ONE line
// naming it (the daemon's `busy` answer carries these words across the wire).
import { expect, test } from 'bun:test';
import { busyFacts, workInFlight, type BusyRow } from '../busy-work';

const idle = {
  conversations: [{ id: 'desk', title: 'Research chat', busy: false }],
  children: [{ id: 't1', label: 'helper', running: false }],
  jobs: [{ id: 'job-1', label: 'sleep 30', running: false }],
};

test('an idle hub answers [] — a kill ends nothing running', () => {
  expect(workInFlight(idle)).toEqual([]);
  expect(workInFlight({ conversations: [], children: [], jobs: [] })).toEqual([]);
});

test('a busy conversation adds one line naming it', () => {
  const words = workInFlight({ ...idle, conversations: [{ id: 'desk', title: 'Research chat', busy: true }] });
  expect(words).toHaveLength(1);
  expect(words[0]).toContain('Research chat');
});

test('a busy conversation with no title is named by its id', () => {
  // `busy` is one mark at this layer whatever made the conversation busy — a running
  // turn and one waiting on the person's answer are named the same here. What counts as
  // busy is the daemon's fact mapping (`busyFacts`), pinned below.
  const words = workInFlight({ ...idle, conversations: [{ id: 'desk', busy: true }] });
  expect(words).toHaveLength(1);
  expect(words[0]).toContain('desk');
});

test('a running child adds one line naming it', () => {
  const words = workInFlight({ ...idle, children: [{ id: 't1', label: 'helper', running: true }] });
  expect(words).toHaveLength(1);
  expect(words[0]).toContain('helper');
});

test('a running job adds one line naming it, with no turn at all', () => {
  const words = workInFlight({ ...idle, jobs: [{ id: 'job-1', label: 'sleep 30', running: true }] });
  expect(words).toHaveLength(1);
  expect(words[0]).toContain('sleep 30');
});

test('several things at once: one line each, in the state\'s order', () => {
  const words = workInFlight({
    conversations: [{ id: 'desk', title: 'Research chat', busy: true }],
    children: [{ id: 't1', label: 'helper', running: true }],
    jobs: [{ id: 'job-1', label: 'sleep 30', running: true }],
  });
  expect(words).toHaveLength(3);
  expect(words[0]).toContain('Research chat');
  expect(words[1]).toContain('helper');
  expect(words[2]).toContain('sleep 30');
});

// ─── the daemon's fact mapping (`busyFacts`) ─────────────────────────────────
// The rows are the wire's own `ConversationInfo` shape, structurally — no mock between
// these rows and the rows the daemon hands over. Each of the four things a kill ends has
// a row of its own below, so no term of the mapping can be dropped or narrowed unheard.
const row = (over: Partial<BusyRow> = {}): BusyRow => ({
  id: 'desk',
  title: 'Research chat',
  snap: { busy: null, pendingConfirm: null, pendingQuestion: null },
  tree: [],
  ...over,
});
const node = (over: Partial<BusyRow['tree'][number]> = {}): BusyRow['tree'][number] => ({
  key: 't1', label: 'helper', kind: 'task', status: 'idle', ...over,
});

test('a turn waiting on its ask is busy — a confirm or a question, each on its own', () => {
  const confirm = busyFacts([row({ snap: { busy: null, pendingConfirm: { name: 'run_command' }, pendingQuestion: null } })]);
  expect(confirm.conversations).toEqual([{ id: 'desk', title: 'Research chat', busy: true }]);
  const question = busyFacts([row({ snap: { busy: null, pendingConfirm: null, pendingQuestion: { question: 'which one?' } } })]);
  expect(question.conversations).toEqual([{ id: 'desk', title: 'Research chat', busy: true }]);
});

test('a conversation whose own run is on is busy, whatever the busy kind', () => {
  for (const kind of ['turn', 'shell', 'command', 'interactive']) {
    const facts = busyFacts([row({ snap: { busy: kind, pendingConfirm: null, pendingQuestion: null } })]);
    expect(facts.conversations[0]!.busy).toBe(true);
  }
});

test('a quiet conversation is not busy, and one row\'s work never marks another', () => {
  const facts = busyFacts([
    row(),
    row({ id: 'other', title: 'Other', snap: { busy: 'turn', pendingConfirm: null, pendingQuestion: null } }),
  ]);
  expect(facts.conversations).toEqual([
    { id: 'desk', title: 'Research chat', busy: false },
    { id: 'other', title: 'Other', busy: true },
  ]);
});

test('a child runs while its run is in flight — anything but idle', () => {
  for (const status of ['working', 'waiting', 'asks', 'queued', 'delayed']) {
    const facts = busyFacts([row({ tree: [node({ status })] })]);
    expect(facts.children).toEqual([{ id: 't1', label: 'helper', running: true }]);
    expect(workInFlight(facts)).toEqual(['a child is working — «helper»']);
  }
  const idleChild = busyFacts([row({ tree: [node({ status: 'idle' })] })]);
  expect(idleChild.children).toEqual([{ id: 't1', label: 'helper', running: false }]);
  expect(workInFlight(idleChild)).toEqual([]);
});

test('a job runs while its process is alive, by the node\'s own flag', () => {
  const running = busyFacts([row({ tree: [{ key: 'job-1', label: 'job-1', kind: 'shell', status: 'working', shell: { id: 'job-1', command: 'sleep 30', running: true } }] })]);
  expect(running.jobs).toEqual([{ id: 'job-1', label: 'sleep 30', running: true }]);
  expect(workInFlight(running)).toEqual(['a job is running — «sleep 30»']);
  const ended = busyFacts([row({ tree: [{ key: 'job-1', label: 'job-1', kind: 'shell', status: 'working', shell: { id: 'job-1', command: 'sleep 30', running: false } }] })]);
  expect(ended.jobs).toEqual([{ id: 'job-1', label: 'sleep 30', running: false }]);
  expect(workInFlight(ended)).toEqual([]);
});

test('a shell node without its job still says it by the working status', () => {
  const facts = busyFacts([row({ tree: [{ key: 'job-2', label: 'job-2', kind: 'shell', status: 'working' }] })]);
  expect(facts.jobs).toEqual([{ id: 'job-2', label: 'job-2', running: true }]);
  const idle = busyFacts([row({ tree: [{ key: 'job-2', label: 'job-2', kind: 'shell', status: 'idle' }] })]);
  expect(idle.jobs).toEqual([{ id: 'job-2', label: 'job-2', running: false }]);
});

test('one row\'s whole world: the four things a kill ends, named in the tree\'s order', () => {
  const words = workInFlight(busyFacts([row({
    snap: { busy: null, pendingConfirm: { name: 'run_command' }, pendingQuestion: null },
    tree: [
      node({ status: 'working' }),
      { key: 'job-1', label: 'job-1', kind: 'shell', status: 'idle', shell: { id: 'job-1', command: 'sleep 30', running: true } },
    ],
  })]));
  expect(words).toEqual([
    'a turn is running in «Research chat»',
    'a child is working — «helper»',
    'a job is running — «sleep 30»',
  ]);
});
