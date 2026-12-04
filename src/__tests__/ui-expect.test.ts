// The matcher and the report lines behind `scripts/ui-frames.ts --expect`: the strings
// a checkpoint's frame must hold (and optionally must not), and the exact lines a run
// prints. The script has no test of its own beyond the spawn smoke next to this file;
// what it decides lives here, where it is cheap to pin.
import { describe, expect, test } from 'bun:test';
import { NO_CHECKS, checkCount, checkFrameExpect, heldLine, missedLines, noChecks, totalsLine } from './helpers/ui-expect.ts';

const frame = ['╭─ chat ─╮', '│ a question being typed', '╰────────╯'].join('\n');

describe('checkFrameExpect', () => {
  test('a frame that holds what is expected passes', () => {
    expect(checkFrameExpect({ has: ['a question being typed'] }, frame)).toEqual({ ok: true });
    expect(checkFrameExpect({ has: ['a question being typed'], not: ['Enter to send'] }, frame)).toEqual({ ok: true });
    expect(checkFrameExpect({}, frame)).toEqual({ ok: true });
  });

  test('a miss names the missing string', () => {
    expect(checkFrameExpect({ has: ['a question being typed', 'Enter to send'] }, frame)).toEqual({
      ok: false,
      missing: ['Enter to send'],
      unexpected: [],
    });
  });

  test('not: an absent string is a miss when present', () => {
    expect(checkFrameExpect({ not: ['a question being typed'] }, frame)).toEqual({
      ok: false,
      missing: [],
      unexpected: ['a question being typed'],
    });
  });

  test('every string is checked, not only the first miss', () => {
    expect(checkFrameExpect({ has: ['nope', 'a question being typed', 'also absent'], not: ['chat'] }, frame)).toEqual({
      ok: false,
      missing: ['nope', 'also absent'],
      unexpected: ['chat'],
    });
  });
});

describe('the report lines', () => {
  test('a checkpoint that held is reported with its check count', () => {
    expect(checkCount({ has: ['a'], not: ['b', 'c'] })).toBe(3);
    expect(heldLine('input', 'text in the field', 2)).toBe('ok   input · text in the field — 2 checks');
  });

  test('a miss is one line per string, naming the scenario and the checkpoint', () => {
    expect(missedLines('input', 'text in the field', { missing: ['Enter to send'], unexpected: ['no conversation'] })).toEqual([
      'MISS input · text in the field — missing: "Enter to send"',
      'MISS input · text in the field — unexpected: "no conversation"',
    ]);
  });

  test("a run's totals count the scenarios, the checks and the strings that missed", () => {
    expect(totalsLine(3, 5, 9, 2)).toBe('scenarios: 3 · checkpoints: 5 · checks: 9 · missed: 2');
  });

  test('a scenario with no checks is marked, not green', () => {
    expect(noChecks(0)).toEqual([NO_CHECKS]);
    expect(NO_CHECKS).toBe('no checks');
    expect(noChecks(2)).toEqual([]);
  });
});
