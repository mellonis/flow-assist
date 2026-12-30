// The desk's view helpers: which keys the hint row offers for the row under the cursor,
// and which DeskKey a terminal key stands for.
import { expect, test } from 'bun:test';
import { deskHintTable, deskKey } from '../pipeline-desk.ts';
import type { DeskRow, DeskState } from '../../assistant/pipeline-desk.ts';
import type { RunRow } from '../../server/protocol.ts';

const state = (patch: Partial<DeskState> = {}): DeskState => ({ tab: 'pipelines', scope: 'on', filter: '', cursor: 0, notice: '', ...patch });
const caps = (hints: { cap: string; label: string }[]) => hints.map((h) => `${h.cap} ${h.label}`);

const run = (opts: Partial<RunRow> = {}): RunRow => ({
  sourceKey: 'person', dedupeKey: 'k', startedAt: '2027-01-01T00:00:00.000Z', verdict: 'outcome', outcomeStatus: 'done', deferrals: [], pipeline: 'p', ...opts,
});
const ledgerRow = (opts: { sessionId?: string; params?: Record<string, string> } = {}): DeskRow => {
  const r = run({ ...(opts.sessionId ? { sessionId: opts.sessionId } : {}), ...(opts.params ? { params: opts.params } : {}) });
  return { tab: 'pipelines', id: 'run:k', label: 'done — you', detail: [], runs: [r] };
};
const open = (): DeskState => state({ open: { tab: 'pipelines', id: 'p', label: 'p', detail: [], runs: [] } });

test('a detail ledger row offers open only with a session and run again only with recorded args', () => {
  // A row with both: the session is opened by ⏎ and the run repeated by r.
  expect(caps(deskHintTable(open(), ledgerRow({ sessionId: 'sess-1', params: { a: '1' } }))))
    .toEqual(['↑↓ pick', '⏎ open', 'r run again', 'Esc back']);
  // No session: the row says `session gone` on ⏎, and no ⏎ is offered.
  expect(caps(deskHintTable(open(), ledgerRow({ params: { a: '1' } }))))
    .toEqual(['↑↓ pick', 'r run again', 'Esc back']);
  // No args recorded: r would refuse, and ⏎ still opens the session.
  expect(caps(deskHintTable(open(), ledgerRow({ sessionId: 'sess-1' }))))
    .toEqual(['↑↓ pick', '⏎ open', 'Esc back']);
  // Neither: nothing but the way back.
  expect(caps(deskHintTable(open(), ledgerRow()))).toEqual(['↑↓ pick', 'Esc back']);
  // No ledger rows at all: not even the pick.
  expect(caps(deskHintTable(open(), undefined))).toEqual(['Esc back']);
});

test('a tab with rows offers its levers; an empty tab only the new key and the way out', () => {
  const row: DeskRow = { tab: 'pipelines', id: 'p', label: 'p', detail: [] };
  expect(caps(deskHintTable(state(), row)))
    .toEqual(['↑↓ pick', '⏎ detail', 'Esc close', '⇥ off', 'r run', 'e enable', 'p disable', '^x remove', '^n new']);
  expect(caps(deskHintTable(state(), undefined))).toEqual(['↑↓ pick', 'Esc close', '⇥ off', '^n new']);
  // A binding is written by hand: the Triggers tab names no `^N`.
  expect(caps(deskHintTable(state({ tab: 'triggers' }), undefined))).toEqual(['↑↓ pick', 'Esc close', '⇥ off']);
  expect(caps(deskHintTable(state({ tab: 'schedules' }), row))).toContain('p pause');
  // A prompt replaces every key with its own two.
  expect(caps(deskHintTable(state({ prompt: { kind: 'new-pipeline', text: 'a' } }), row))).toEqual(['⏎ make', 'Esc cancel']);
});

test('deskKey maps the terminal keys to the desk keys and refuses the chords that are not its own', () => {
  expect(deskKey({ name: 'up' })).toBe('up');
  expect(deskKey({ name: 'down' })).toBe('down');
  expect(deskKey({ name: 'return' })).toBe('enter');
  expect(deskKey({ name: 'escape' })).toBe('escape');
  expect(deskKey({ name: 'tab' })).toBe('tab');
  expect(deskKey({ name: 'tab', shift: true })).toBeNull();
  expect(deskKey({ name: 'backspace' })).toBe('backspace');
  expect(deskKey({ name: 'x', ctrl: true })).toBe('remove');
  expect(deskKey({ name: 'n', ctrl: true })).toBe('new');
  expect(deskKey({ name: 'z', ctrl: true })).toBeNull();
  expect(deskKey({ name: 'a', meta: true })).toBeNull();
  expect(deskKey({ name: 'r' })).toBe('r');
  expect(deskKey({ name: 'e' })).toBe('e');
  expect(deskKey({ name: 'p' })).toBe('p');
  expect(deskKey({ name: 'b' })).toEqual({ char: 'b' });
  expect(deskKey({ name: 'paste', text: 'a\nb' })).toEqual({ char: 'a b' });
  expect(deskKey({ name: 'paste', text: '' })).toBeNull();
  expect(deskKey({ name: 'f5' })).toBeNull();
});
