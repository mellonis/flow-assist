// The tasks extension (SEP-2663): the poll interval's floor and every wording a task's
// end is reported with.
import { describe, expect, test } from 'bun:test';
import { pollInterval, taskFailed, taskNeedsInput, taskStillWorking, TASK_CANCELLED, TOOL_NEEDS_INPUT } from '../tasks.ts';

describe('pollInterval', () => {
  test('the 1 s floor stands for anything omitted, non-finite or under it', () => {
    expect(pollInterval(undefined)).toBe(1000);
    expect(pollInterval(0)).toBe(1000);
    expect(pollInterval(250)).toBe(1000);
    expect(pollInterval(1000)).toBe(1000);
    expect(pollInterval(5000)).toBe(5000);
    expect(pollInterval('x')).toBe(1000);
    expect(pollInterval(null)).toBe(1000);
    expect(pollInterval(Number.NaN)).toBe(1000);
    expect(pollInterval(Number.POSITIVE_INFINITY)).toBe(1000);
  });
});

describe('the task wordings', () => {
  test('still working names the task and the seconds', () => {
    expect(taskStillWorking('T-1', 2)).toBe('the task T-1 was still working after 2 s — cancellation requested');
  });

  test('cancelled is said in the spec\'s own words', () => {
    expect(TASK_CANCELLED).toBe('the task was cancelled on the server');
  });

  test('failed carries the status message and the error message, both when both are there', () => {
    expect(taskFailed({ statusMessage: 'the build broke' })).toBe('the task failed — the build broke');
    expect(taskFailed({ error: { message: 'exit 2' } })).toBe('the task failed — exit 2');
    expect(taskFailed({ statusMessage: 'the build broke', error: { message: 'exit 2' } })).toBe('the task failed — the build broke; exit 2');
    expect(taskFailed({})).toBe('the task failed');
  });

  test('input required names the task, and the tool call\'s own refusal carries no task', () => {
    expect(taskNeedsInput('T-1')).toBe('the task T-1 needs input the host does not give (no elicitation, sampling or roots) — cancellation requested');
    expect(TOOL_NEEDS_INPUT).toBe('the tool call needs input the host does not give (no elicitation, sampling or roots)');
  });
});
