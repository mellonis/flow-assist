// A session the chat has left: what lands in its inbox starts a turn on its own, the
// budget `ai.leftMaxWakes` bounds it — the ends of the model's shells included — and a
// message from the person resets it.
import { afterEach, expect, test } from 'bun:test';
import type { Conversation } from '../assistant/conversation.ts';
import type { InboxItem } from '../assistant/conversation-types.ts';
import type { ShellJob } from '../assistant/shell-job.ts';
import { ScriptedModel } from './helpers/scripted';
import { closeRigs, conversationRig, type Rig } from './helpers/conversation';

const strays: ShellJob[] = [];
afterEach(() => {
  for (const j of strays.splice(0)) { try { j.killNow('exit'); } catch { /* ended */ } }
  closeRigs();
});

// A job of `c` started the way the model's tool starts one, kept at once.
function job(c: Conversation, command: string, by: 'model' | 'person' = 'model'): ShellJob {
  const r = c.startJob({ command, cwd: c.shell.cwd(), by });
  if (!('job' in r)) throw new Error(r.refused);
  strays.push(r.job);
  return r.job;
}
const wakes = (c: Conversation) => { const seen: { job: string; woke: boolean }[] = []; c.on('shell-wake', (e) => seen.push({ job: e.job, woke: e.woke })); return seen; };

const resultItem = (text: string, quiet = false): InboxItem =>
  ({ kind: 'result', from: { key: 'c1', label: 'scout', what: 'subagent' }, text, quiet });
const notes = (c: Conversation): string[] => c.rows().filter((m) => m.role === 'note').map((m) => String(m.content));

// A conversation the chat leaves while one of its turns is held, `landed` reaching its
// inbox while that turn runs — the way a task's result reaches a session that is busy:
// kept loaded, headless. The held turn is let go once the chat has left.
async function leftWhileBusy(rig: Rig, model: ScriptedModel, landed: InboxItem[] = []): Promise<Conversation> {
  const at = rig.conv;
  void at.send('go');
  await rig.until(() => model.held, 5_000);
  for (const item of landed) at.deliver(item);
  const { left, outcome } = rig.switchTo();
  expect(left).toBe(at);
  expect(outcome).toBe('kept');
  expect(at.headless).toBe(true);
  model.release();
  return at;
}

test('a task\'s result starts a follow-up turn in a session the chat has left', async () => {
  const model = new ScriptedModel();
  model.script([{ hold: true }, { text: 'working' }], [{ text: 'Read.' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: true } });
  const at = await leftWhileBusy(rig, model, [resultItem('scout finished:\nall good')]);
  await rig.until(() => model.requests.length === 2, 5_000);
  await rig.idle();
  expect(at.api.some((m) => m.role === 'bg' && String(m.content).includes('all good'))).toBe(true);
  expect(notes(at)).toEqual([]);
});

test('a left session stops at ai.leftMaxWakes turns in a row; the next landing is a row and a note says so', async () => {
  const model = new ScriptedModel();
  model.script([{ hold: true }, { text: 'working' }], [{ hold: true }, { text: 'a' }], [{ hold: true }, { text: 'b' }], [{ text: 'c' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: true, leftMaxWakes: 2 } });
  const at = await leftWhileBusy(rig, model, [resultItem('scout finished:\none')]);
  await rig.until(() => model.requests.length === 2 && model.held, 5_000);
  at.deliver(resultItem('scout finished:\ntwo'));
  model.release();
  await rig.until(() => model.requests.length === 3 && model.held, 5_000);
  at.deliver(resultItem('scout finished:\nthree'));
  model.release();
  await rig.until(() => at.inbox.length === 0, 5_000);
  expect(model.requests.length).toBe(3);
  expect(notes(at)).toContain('left — the model was woken 2 times in a row without a message from you, so it reads this with your next message');
  expect(at.rows().some((m) => m.role === 'bg' && String(m.content).includes('three'))).toBe(true);
});

test('taking the session back on screen resets the left budget', async () => {
  const model = new ScriptedModel();
  model.script([{ hold: true }, { text: 'working' }], [{ hold: true }, { text: 'a' }], [{ text: 'back' }], [{ text: 'b' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: true, leftMaxWakes: 1 } });
  const at = await leftWhileBusy(rig, model, [resultItem('scout finished:\none')]);
  await rig.until(() => model.requests.length === 2 && model.held, 5_000); // the one turn the budget allows
  at.deliver(resultItem('scout finished:\ntwo'));
  model.release();
  await rig.until(() => at.inbox.length === 0, 5_000); // the budget is spent: the landing is a row
  expect(model.requests.length).toBe(2);
  // The person comes back to the session and writes: the budget starts over.
  const back = rig.open(at.sessionId!);
  await back.send('back');
  expect(model.requests.length).toBe(3);
  await rig.idle();
  back.deliver(resultItem('scout finished:\nthree'));
  await rig.until(() => model.requests.length === 4, 5_000);
});

test('an inbox turn spends the budget and does not reset it; the next landing is a row', async () => {
  const model = new ScriptedModel();
  model.script([{ hold: true }, { text: 'working' }], [{ hold: true }, { text: 'a' }], [{ text: 'b' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: true, leftMaxWakes: 1 } });
  const at = await leftWhileBusy(rig, model, [resultItem('scout finished:\none')]);
  await rig.until(() => model.requests.length === 2 && model.held, 5_000); // an inbox turn, not the person's
  at.deliver(resultItem('scout finished:\ntwo'));
  model.release();
  await rig.until(() => at.inbox.length === 0, 5_000);
  await rig.until(() => !at.busy, 5_000);
  expect(model.requests.length).toBe(2); // the inbox turn left the one turn spent
  expect(notes(at)).toContain('left — the model was woken 1 time in a row without a message from you, so it reads this with your next message');
  expect(at.rows().some((m) => m.role === 'bg' && String(m.content).includes('two'))).toBe(true);
});

test('the session on screen has no cap: every landing starts its turn even with ai.leftMaxWakes: 1', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'hi' }], [{ text: 'a' }], [{ text: 'b' }], [{ text: 'c' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: true, leftMaxWakes: 1 } });
  await rig.conv.send('hi');
  await rig.idle();
  for (let i = 1; i <= 3; i++) {
    rig.conv.deliver(resultItem(`scout finished:\nr${i}`));
    await rig.until(() => model.requests.length === i + 1, 5_000);
    await rig.idle();
  }
  expect(notes(rig.conv)).toEqual([]);
});

test('a left session spends its budget on shell ends: the next end lands as a row with a note', async () => {
  const model = new ScriptedModel();
  model.script([{ hold: true }, { text: 'working' }], [{ hold: true }, { text: 'one' }], [{ text: 'two' }]);
  const rig = conversationRig(model, { ai: { leftMaxWakes: 1 } });
  const at = rig.conv;
  void at.send('go');
  await rig.until(() => model.held, 5_000);
  const seen = wakes(at);
  const { left, outcome } = rig.switchTo(); // left while the turn runs: kept, headless
  expect(left).toBe(at);
  expect(outcome).toBe('kept');
  const j1 = job(at, 'echo first');
  await j1.wait(5_000);
  // The held turn ends; the shell end in the inbox wakes a turn, spending the budget.
  model.release();
  await rig.until(() => model.requests.length === 2 && model.held, 5_000);
  const j2 = job(at, 'echo second');
  await j2.wait(5_000);
  // The woken turn ends: the budget of 1 is spent, so this end lands as a row.
  model.release();
  await rig.until(() => at.rows().some((m) => m.role === 'bg' && String(m.content).includes('echo second')), 5_000);
  await rig.idle();
  expect(model.requests.length).toBe(2); // the budget of 1 is spent
  expect(seen.map((s) => s.woke)).toEqual([true, false]);
  expect(at.rows().some((m) => m.role === 'note' && String(m.content) === 'sh-2 ended — left — the model was woken 1 time in a row without a message from you, so it reads this with your next message')).toBe(true);
});
