// A completion claim stands on what the session record holds: a claim-shaped final
// answer is fixed to name the newest verdict in the record — read only from there,
// never from an answer. Everything else is kept exactly as the model wrote it: a
// passing remark, and every answer with the seat (`ai.reviewer`) off or unset.
import { afterEach, expect, test } from 'bun:test';
import type { ChildSpec } from '../assistant/conversation-types.ts';
import { nameVerdict } from '../assistant/reviews.ts';
import { ScriptedModel, type RecordedRequest } from './helpers/scripted';
import { closeRigs, conversationRig, type Rig } from './helpers/conversation';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; closeRigs(); });

const system = (req: RecordedRequest): string => String(req.messages.find((m) => m.role === 'system')?.content ?? '');
const checkScript = (model: ScriptedModel, task: string) => model.when((req) => system(req).includes(`The person's task: ${task}`) && (req as { stream?: boolean }).stream === true);

// A session whose record holds `report`, and then a final answer — through the
// channels the real ones use: the report is a child's, delivered (the record's only
// way in), and the answer is a turn of the conversation itself.
async function claimed(report: string, answer: string, ai: Record<string, unknown>) {
  const model = new ScriptedModel();
  checkScript(model, 'check that').script([{ text: report }]);
  model.script([{ text: answer }]);
  // A landed result is rows here: the session gets no follow-up turn of its own.
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false, ...ai } });
  rig.registry.show(rig.conv);
  const id = rig.conv.journal({ t: 'row', role: 'user', text: 'check it' }, { person: true });
  const spec: ChildSpec = { kind: 'subagent', label: 'reviewer', prompt: 'check that', by: 'model' };
  const started = rig.conv.startChild(spec, id);
  if ('refused' in started) throw new Error(started.refused);
  const r = await started.run();
  if (r.outcome !== 'answer') throw new Error(`the seed report did not land: ${r.outcome}`);
  await rig.idle();
  await rig.conv.send('Finish the job.');
  await rig.idle();
  await rig.until(() => rig.journal().some((e) => e.t === 'answer'));
  return rig;
}

// Every start line the session's record holds: who was spawned, in order.
const spawned = (rig: Rig): string[] => rig.journal().filter((e) => e.t === 'subagent' && e.event === 'start').map((e) => String(e.label));

test('a claim-shaped answer names the verdict already in the record — no reviewer run', async () => {
  const fixed = `Done.\n\n${nameVerdict({ kind: 'approve', text: '' }, 'reviewer')}`;
  const rig = await claimed('The seal is checked.\nVerdict: approve', 'Done.', { reviewer: 'on' });
  // The seed's own start is the only one: naming what the record holds spawns nothing.
  expect(spawned(rig)).toEqual(['reviewer']);
  expect(rig.conv.content).toBe(fixed);
  // The fixed text is what commits — once, as the record shows.
  const answers = rig.journal().filter((e) => e.t === 'answer');
  expect(answers).toHaveLength(1);
  expect(answers[0]!.text).toBe(fixed);
});

test('a passing remark is fixed untouched', async () => {
  const rig = await claimed('The seal is checked.\nVerdict: approve', 'The build is done.', { reviewer: 'on' });
  // A completion word behind a named artifact is a remark about one thing, not a
  // claim about the task: nothing is appended to it.
  expect(rig.conv.content).toBe('The build is done.');
});

test('with the seat off the answer is untouched', async () => {
  const rig = await claimed('The seal is checked.\nVerdict: approve', 'Done.', { reviewer: 'off' });
  expect(rig.conv.content).toBe('Done.');
});

test('with the seat unset the answer is untouched — the seat is off by default', async () => {
  const rig = await claimed('The seal is checked.\nVerdict: approve', 'Done.', {});
  expect(rig.conv.content).toBe('Done.');
});

test('with the seat in ask the record hit names the verdict exactly as on does, and asks nothing', async () => {
  const fixed = `Done.\n\n${nameVerdict({ kind: 'approve', text: '' }, 'reviewer')}`;
  const rig = await claimed('The seal is checked.\nVerdict: approve', 'Done.', { reviewer: 'ask' });
  // Naming what the record already holds costs no run and leaves no question open.
  expect(spawned(rig)).toEqual(['reviewer']);
  expect(rig.pending()).toBeNull();
  expect(rig.conv.content).toBe(fixed);
});
