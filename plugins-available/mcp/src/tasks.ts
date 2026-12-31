// The tasks extension (SEP-2663): the shape of a task as `tools/call` answers it and
// `tasks/get` returns it, the poll interval's floor, and the wordings a task's end is
// reported with. Pure: no client, no timers.
import type { McpCallResult } from './client.ts';

export type TaskStatus = 'working' | 'input_required' | 'completed' | 'failed' | 'cancelled';

// A task as the server describes it: the `CreateTaskResult` a `tools/call` may answer
// with, and the answer to `tasks/get` (which may carry the finished `result`). Only the
// fields this client reads are named.
export type TaskInfo = {
  taskId: string;
  status: TaskStatus;
  statusMessage?: string;
  error?: { message?: string };
  result?: McpCallResult;
  pollIntervalMs?: number;
};

// The wait before a `tasks/get`: the server's `pollIntervalMs`, never under 1 s, and 1 s
// when omitted or not a finite number.
export function pollInterval(ms: unknown): number {
  return typeof ms === 'number' && Number.isFinite(ms) ? Math.max(1000, ms) : 1000;
}

// The task was still working when the call's whole budget ran out; `tasks/cancel` was
// sent.
export function taskStillWorking(taskId: string, seconds: number): string {
  return `the task ${taskId} was still working after ${seconds} s — cancellation requested`;
}

// The server answered `cancelled`.
export const TASK_CANCELLED = 'the task was cancelled on the server';

// The task failed: the server's `statusMessage` and the task's `error.message`, both
// when both are there.
export function taskFailed(task: Pick<TaskInfo, 'statusMessage' | 'error'>): string {
  const parts = [task.statusMessage, task.error?.message].filter((s): s is string => typeof s === 'string' && s.length > 0);
  return parts.length ? `the task failed — ${parts.join('; ')}` : 'the task failed';
}

// The task asked for input the host cannot give.
export function taskNeedsInput(taskId: string): string {
  return `the task ${taskId} needs input the host does not give (no elicitation, sampling or roots) — cancellation requested`;
}

// A `tools/call` answered `resultType: 'input_required'` — a multi round-trip request
// the host has no elicitation, sampling or roots to answer.
export const TOOL_NEEDS_INPUT = 'the tool call needs input the host does not give (no elicitation, sampling or roots)';
