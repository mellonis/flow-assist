// What a kill of the daemon would end — the `serve --stop`/`--restart` guard's words
// (`src/server/busy-work.ts`). Pure over the state it is handed: the daemon names the
// facts, this says them. An idle hub answers `[]` — a kill ends nothing running — and
// every thing a kill ends adds ONE line naming it (the daemon's `busy` answer carries
// these words across the wire).
import { expect, test } from 'bun:test';
import { workInFlight } from '../busy-work';

const idle = {
  conversations: [{ id: 'desk', title: 'Research chat', busy: false }],
  children: [{ id: 't1', label: 'helper', running: false }],
  jobs: [{ id: 'job-1', label: 'sleep 30', running: false }],
};

test('an idle hub answers [] — a kill ends nothing running', () => {
  expect(workInFlight(idle)).toEqual([]);
  expect(workInFlight({ conversations: [], children: [], jobs: [] })).toEqual([]);
});

test('a busy turn adds one line naming its conversation', () => {
  const words = workInFlight({ ...idle, conversations: [{ id: 'desk', title: 'Research chat', busy: true }] });
  expect(words).toHaveLength(1);
  expect(words[0]).toContain('Research chat');
});

test('a turn waiting on its ask counts as busy — it is not ended', () => {
  // The daemon marks a turn busy while it runs OR waits on the person: a kill ends the
  // answer behind the ask either way, so the same one line names it.
  const words = workInFlight({ ...idle, conversations: [{ id: 'desk', busy: true }] });
  expect(words).toHaveLength(1);
  // A conversation with no title is named by its id.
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
