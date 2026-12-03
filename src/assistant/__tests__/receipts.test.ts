// Receipts (src/assistant/receipts.ts): a claim's reference to a tool call resolves
// against the journal's recorded rows — the record that survives a compaction fold and
// a restart — and nothing else. The tests pin what resolves and what is refused.
import { expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendJournal, callEndEvent, callStartEvent, readJournal, type JournalEvent } from '../journal.ts';
import { journalReceipts } from '../receipts.ts';
import { journalPath, newSessionId } from '../sessions.ts';
import { findToolResult } from '../tool-results.ts';

// The journal's own events for one call: it begins, and it ends with the text the tool
// returned (the `result` the `call` row records — `outcome` says how it ended).
const started = (id: string, name = 'run_command') => callStartEvent({ id, name, args: {}, confirm: true });
const ended = (id: string, result: string, { name = 'run_command', outcome = 'ok' }: { name?: string; outcome?: string } = {}) =>
  callEndEvent({ id, name, args: {}, outcome, detail: result }, {});

test('a recorded call with a result resolves', () => {
  const rows = [started('toolu_01', 'run_command'), ended('toolu_01', 'hello\nworld')];
  expect(journalReceipts(rows)('toolu_01')).toEqual({ ok: true, tool: 'run_command', text: 'hello\nworld' });
});

test('an unknown reference is refused with a message naming it', () => {
  const status = journalReceipts([started('toolu_01'), ended('toolu_01', 'done')])('tool_ghost');
  expect(status.ok).toBe(false);
  expect(status.ok === false && status.error).toContain('tool_ghost');
});

test('a call still in flight (no result yet) is refused', () => {
  const status = journalReceipts([started('toolu_01')])('toolu_01');
  expect(status.ok).toBe(false);
  expect(status.ok === false && status.error).toContain('toolu_01');
});

test('resolution reads the journal rows, not the live history', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'receipts-')), 'sessions');
  const file = journalPath(dir, newSessionId());
  appendJournal(file, started('toolu_01'));
  appendJournal(file, ended('toolu_01', 'all tests pass'));
  const rows: JournalEvent[] = readJournal(file)!;
  // The live history is empty — what a compaction fold leaves — and resolves nothing;
  // the rows are the whole of what the resolver is given to read.
  expect(findToolResult([], 'toolu_01').ok).toBe(false);
  expect(journalReceipts(rows)('toolu_01')).toEqual({ ok: true, tool: 'run_command', text: 'all tests pass' });
});

test('the latest result wins when ids repeat', () => {
  const rows = [
    started('toolu_01'), ended('toolu_01', 'the run failed'),
    started('toolu_01'), ended('toolu_01', 'the re-run passed'),
  ];
  expect(journalReceipts(rows)('toolu_01')).toEqual({ ok: true, tool: 'run_command', text: 'the re-run passed' });
});

test('a declined or error result is a receipt, its text the result', () => {
  const rows = [
    started('tool_declined'), ended('tool_declined', 'Nothing was changed.', { outcome: 'declined' }),
    started('tool_error'), ended('tool_error', 'ERROR: command not found', { outcome: 'error' }),
  ];
  const resolve = journalReceipts(rows);
  expect(resolve('tool_declined')).toEqual({ ok: true, tool: 'run_command', text: 'Nothing was changed.' });
  expect(resolve('tool_error')).toEqual({ ok: true, tool: 'run_command', text: 'ERROR: command not found' });
});
