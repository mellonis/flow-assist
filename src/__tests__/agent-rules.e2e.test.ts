// The reaction rules as a pipeline meets them: an agent file's `on-ask` header, read by
// the run's own launcher, narrows or answers the asks its turn parks — and an ask no rule
// matches stays the mode's and the `pipelines.askWaitMs` wait's. The clock is the test's
// seam; nothing sleeps.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { closeRigs, conversationRig, type Rig } from '../__tests__/helpers/conversation.ts';
import { ScriptedModel } from '../__tests__/helpers/scripted.ts';
import { askClock } from '../assistant/child-ask-guard.ts';
import { PipelineRuns, pipelineClock } from '../assistant/pipeline-runs.ts';
import { readRuns } from '../assistant/runs-ledger.ts';
import { hostStateDir } from '../config/load.ts';
import type { PipelineLaunchSpec } from '../server/protocol.ts';

const realAfter = pipelineClock.after;
const realClear = pipelineClock.clear;
const realNow = askClock.now;
const agentFiles: string[] = [];
afterEach(() => {
  pipelineClock.after = realAfter;
  pipelineClock.clear = realClear;
  askClock.now = realNow;
  closeRigs();
  // The agents directory is the process's host state and outlives this file: leave no
  // file a later test's agent finder would list.
  for (const file of agentFiles.splice(0)) fs.rmSync(file, { force: true });
});

function agentFile(name: string, onAsk: string, auto = 'reads'): void {
  const dir = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.md`);
  fs.writeFileSync(file, `---\ndescription: ${name} pipeline\nauto: ${auto}\nwrites: ask\non-ask: ${onAsk}\n---\nTidy the workspace and report what changed.\n`);
  agentFiles.push(file);
}

function driverOn(rig: Rig): PipelineRuns {
  return new PipelineRuns({
    registry: rig.registry,
    config: () => rig.config,
    services: () => rig.services as unknown as Record<string, unknown>,
    closed: () => false,
  });
}

const spec = (agent: string, project: string, dedupeKey: string): PipelineLaunchSpec => ({
  agentFile: agent,
  project,
  dedupeKey,
  source: { kind: 'person' },
});

const rowOf = (dedupeKey: string) => readRuns('person').find((r) => r.dedupeKey === dedupeKey);

// The driver's waits by their own duration: the test fires the one it means.
function clockSeam() {
  let now = 1_700_000_000_000;
  askClock.now = () => now;
  const waits: { ms: number; fire: () => void }[] = [];
  pipelineClock.after = (ms, fn) => { const hold = { ms, fire: fn }; waits.push(hold); return hold; };
  pipelineClock.clear = () => {};
  return {
    waits,
    advance(ms: number): void { now += ms; },
    last(ms: number): { ms: number; fire: () => void } {
      const hit = waits.filter((w) => w.ms === ms).at(-1);
      if (!hit) throw new Error(`no ${ms} ms wait was armed`);
      return hit;
    },
  };
}

test('an unmatched ask falls back to the mode and the no-answer wait', async () => {
  // A y/n no rule names is the mode's: `all` with `shell.autoRun` answers the host's own
  // command, exactly as it does without an agent file at all.
  const mode = new ScriptedModel();
  mode.script(
    [{ tool: 'run_command', args: { command: 'echo ran > ran.txt' } }],
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'the mode answered the write' } }],
    [{ text: 'Done.' }],
  );
  const first = conversationRig(mode, {
    shell: { autoRun: true },
    extra: { agents: { maxAuto: 'all' }, pipelines: { askWaitMs: 120_000 } },
  });
  agentFile('rules-fallback-mode', '[{"match":{"tool":"notes_write"},"do":"decline"}]', 'all');
  const one = driverOn(first).launch(spec('rules-fallback-mode', first.root, 'rules-fallback-mode-1'));
  if ('refused' in one) throw new Error(one.refused);
  await first.until(() => !!rowOf('rules-fallback-mode-1'));
  expect(fs.existsSync(path.join(first.root, 'ran.txt'))).toBe(true);
  expect(rowOf('rules-fallback-mode-1')!.verdict).toBe('outcome');

  // A question no rule names parks, and the unattended wait takes the no-answer path.
  const asking = new ScriptedModel();
  asking.script(
    [{ tool: 'ask_user', args: { questions: [{ question: 'Which branch should the tidy use?', options: [{ label: 'main' }, { label: 'the tip' }] }] } }],
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'nobody answered' } }],
    [{ text: 'Done.' }],
  );
  const second = conversationRig(asking, {
    extra: { agents: { maxAuto: 'all' }, pipelines: { askWaitMs: 120_000 } },
  });
  agentFile('rules-fallback-wait', '[{"match":{"tool":"notes_write"},"do":"decline"}]', 'reads');
  const clock = clockSeam();
  const two = driverOn(second).launch(spec('rules-fallback-wait', second.root, 'rules-fallback-wait-1'));
  if ('refused' in two) throw new Error(two.refused);
  const c = second.registry.bySession(two.sessionId)!;
  await second.until(() => !!c.question);
  expect(c.question).not.toBeNull();
  clock.advance(120_000);
  clock.last(120_000).fire();
  await second.until(() => !!rowOf('rules-fallback-wait-1'));
  expect(c.question).toBeNull();
  expect(asking.requests.some((r) => JSON.stringify(r).includes('dismissed the question without answering'))).toBe(true);
});

test("an agent file's rule declines the write the mode would allow and answers its question", async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'run_command', args: { command: 'echo changed > changed.txt' } }],
    [{ tool: 'ask_user', args: { questions: [{ question: 'Which branch should the tidy use?', options: [{ label: 'main' }, { label: 'the tip' }] }] } }],
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'a rule stopped the write and answered' } }],
    [{ text: 'Done.' }],
  );
  const rig = conversationRig(model, {
    shell: { autoRun: true },
    extra: { agents: { maxAuto: 'all' }, pipelines: { askWaitMs: 120_000 } },
  });
  agentFile('rules-reach-run', '[{"match":{"tool":"run_command"},"do":"decline"},{"match":{"kind":"question"},"do":{"answer":"main"}}]', 'all');
  const out = driverOn(rig).launch(spec('rules-reach-run', rig.root, 'rules-reach-run-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => !!rowOf('rules-reach-run-1'));

  // `all` with `shell.autoRun` would run the command; the file's decline took it back.
  expect(fs.existsSync(path.join(rig.root, 'changed.txt'))).toBe(false);
  expect(model.requests.some((r) => JSON.stringify(r).includes('DECLINED'))).toBe(true);
  // The question was answered in the run's own voice, never parked for a person and never
  // worded as the person's answer.
  expect(model.requests.some((r) => JSON.stringify(r).includes('(the rule\'s words) main'))).toBe(true);
  expect(model.requests.some((r) => JSON.stringify(r).includes('The user answered'))).toBe(false);
  expect(rowOf('rules-reach-run-1')).toMatchObject({ verdict: 'outcome', summary: 'a rule stopped the write and answered' });
});
