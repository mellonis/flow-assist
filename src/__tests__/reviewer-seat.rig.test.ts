// A completion claim stands on what the session record holds: a claim-shaped final
// answer is fixed to name the newest verdict in the record — read only from there,
// never from an answer. Everything else is kept exactly as the model wrote it: a
// passing remark, and every answer with the seat (`ai.reviewer`) off or unset.
import { afterEach, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agentHash } from '../assistant/agent-file.ts';
import { recordAgentStart, recordSkillLoad } from '../assistant/agent-trust.ts';
import { scopeHash } from '../assistant/scope-file.ts';
import { absentGroupsNote } from '../assistant/agent-start.ts';
import { Conversation } from '../assistant/conversation.ts';
import { loadSkillFresh } from '../assistant/skill-file.ts';
import { AGENT_FOLLOW_UP } from '../assistant/agent-model.ts';
import { childResultText, type ChildSpec } from '../assistant/conversation-types.ts';
import { nameVerdict } from '../assistant/reviews.ts';
import { planBlock } from '../assistant/system-prompt.ts';
import { ScriptedModel, firstUser, type RecordedRequest } from './helpers/scripted';
import { closeRigs, conversationRig, type Rig } from './helpers/conversation';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
const made: string[] = [];
afterEach(() => {
  globalThis.fetch = realFetch;
  closeRigs();
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const system = (req: RecordedRequest): string => String(req.messages.find((m) => m.role === 'system')?.content ?? '');
const checkScript = (model: ScriptedModel, task: string) => model.when((req) => JSON.stringify(req.messages).includes(`The person's task: ${task}`) && (req as { stream?: boolean }).stream === true);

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
  // claim about the task: nothing is appended to it, and the seat runs nothing.
  expect(spawned(rig)).toEqual(['reviewer']);
  expect(rig.conv.content).toBe('The build is done.');
});

test('with the seat off the answer is untouched', async () => {
  const rig = await claimed('The seal is checked.\nVerdict: approve', 'Done.', { reviewer: 'off' });
  expect(spawned(rig)).toEqual(['reviewer']);
  expect(rig.conv.content).toBe('Done.');
});

test('with the seat unset the answer is untouched — the seat is off by default', async () => {
  const rig = await claimed('The seal is checked.\nVerdict: approve', 'Done.', {});
  expect(spawned(rig)).toEqual(['reviewer']);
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

// ── the route on a record miss ─────────────────────────────────────────────────

// The `@reviewer` profile's file: its body is the checklist instruction, and its report
// ends on a `Verdict:` line. Written as a project file the person has started before
// (its trust recorded), so the route asks nothing.
const REVIEW_BODY = [
  'You are the reviewer. End your report with exactly one line:',
  'Verdict: approve',
  'or',
  'Verdict: needs fixes: <one line per finding>',
].join('\n');
const REVIEW_DOC = `---\ndescription: checks work against the design and ends with a verdict\nwrites: deny\n---\n${REVIEW_BODY}\n`;
const writeReviewer = (rig: Rig, doc: string, trusted = true) => {
  const file = path.join(rig.root, '.flow-assist', 'agents', 'reviewer.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, doc);
  // A project file the person has started before reads as trusted; written without the
  // record it stays the file nobody has vetted.
  if (trusted) recordAgentStart({ path: file, source: { kind: 'project' }, hash: agentHash(doc) });
};
// A project skill the person has recorded at its content — a reviewer file's `skills:`
// may preload it (`agent-skills.ts`, the trust rule the model's own path uses).
const writeSkill = (rig: Rig, name: string, body: string) => {
  const dir = path.join(rig.root, '.flow-assist', 'skills', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\ndescription: ${name} words\n---\n${body}\n`);
  const fresh = loadSkillFresh(dir, { kind: 'project' });
  if (!fresh.ok) throw new Error('the fixture skill is unreadable');
  recordSkillLoad({ dir, path: path.join(dir, 'SKILL.md'), source: { kind: 'project' }, hash: fresh.skill.hash });
};

// A plugin skill a scope's `skills-list:` names: a plugin directory with its manifest and
// one skill, removed after the test.
function pluginWithSkill(name: string, skill: string, body: string): string {
  const plug = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-rev-plug-')));
  const dir = path.join(plug, 'skills', skill);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(plug, 'manifest.json'), JSON.stringify({ name, skills: [`skills/${skill}`] }));
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\ndescription: ${skill} words\n---\n${body}\n`);
  made.push(plug);
  return plug;
}
// A scope file the reviewer file runs under, with the file recorded against that chain.
function scopedReviewer(rig: Rig, scopeName: string, scopeText: string, doc: string): void {
  fs.mkdirSync(path.join(rig.root, '.flow-assist', 'scopes'), { recursive: true });
  fs.writeFileSync(path.join(rig.root, '.flow-assist', 'scopes', `${scopeName}.md`), scopeText);
  const file = path.join(rig.root, '.flow-assist', 'agents', 'reviewer.md');
  recordAgentStart({ path: file, source: { kind: 'project' }, hash: agentHash(doc) }, [{ id: scopeName, hash: scopeHash(scopeText) }]);
}

// The seat's route: an EMPTY record (nothing delivered before the claim), the seat
// `'on'` unless `reviewer` says otherwise, and `answers` — the conversation's own turns,
// in order. The routed reviewer's turn is scripted apart: `The person's task:` is only
// ever a child's system. `consent` answers the seat's y/n where `'ask'` raises it, as
// the person's key does.
async function routed(report: string, answers: string[], opts: { file?: 'trusted' | 'untrusted' | 'none'; doc?: string; reviewer?: 'on' | 'ask'; consent?: boolean; setup?: (rig: Rig) => void } = {}) {
  const model = new ScriptedModel();
  const sub = model.when((req) => JSON.stringify(req.messages).includes("The person's task:") && (req as { stream?: boolean }).stream === true);
  sub.script([{ text: report }]);
  model.script(...answers.map((text) => [{ text }]));
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false, reviewer: opts.reviewer ?? 'on' } });
  if ((opts.file ?? 'trusted') !== 'none') writeReviewer(rig, opts.doc ?? REVIEW_DOC, opts.file !== 'untrusted');
  opts.setup?.(rig);
  rig.registry.show(rig.conv);
  const sending = rig.conv.send('Finish the job.');
  // The seat's y/n is the person's to answer: the turn waits on it, so it is answered
  // before the send's own await.
  if (opts.consent !== undefined) {
    await rig.until(() => rig.pending() !== null);
    rig.answerNext(opts.consent);
  }
  await sending;
  await rig.idle();
  await rig.until(() => rig.journal().some((e) => e.t === 'answer'));
  return { rig, sub };
}

// The bounce copy, verbatim; its why names which seat check refused the claim.
const bounceOf = (why: string) => `Call the whole task done only behind a named reviewer's verdict: ${why}. Say what was done and what remains — "claimed, not verified".`;
// The model's next round keeps the clamp's shelf: what was done and what remains,
// "claimed, not verified" — the honest end behind a claim with no verdict under it.
const SHELF = 'What was done: the job was checked. What remains: no verdict behind the claim — claimed, not verified.';

test('a claim with no verdict behind it runs one reviewer, and the answer names its verdict', async () => {
  const report = 'The seal is checked.\nVerdict: approve';
  const { rig, sub } = await routed(report, ['Done.']);
  // The seat's whole cost: exactly one reviewer run — and its report lands through the
  // usual child-result delivery, as a row.
  expect(spawned(rig)).toEqual(['reviewer']);
  expect(rig.journal().some((e) => e.t === 'row' && e.text === childResultText('reviewer', { outcome: 'answer', text: report }))).toBe(true);
  // The child's task is its file's body (the checklist instruction) with the draft
  // answer and the replayed plan block as the checklist input — the named-agent path's
  // composition, nothing more.
  expect(firstUser(sub.requests[0]!)).toBe(`The person's task: ${REVIEW_BODY}\n\n${AGENT_FOLLOW_UP}\nDone.`);
  // The verdict the delivery parsed into the record is the one the claim names.
  const fixed = `Done.\n\n${nameVerdict({ kind: 'approve', text: '' }, 'reviewer')}`;
  expect(rig.conv.content).toBe(fixed);
});

test('a non-empty plan rides the routed input after the draft answer', async () => {
  const { rig, sub } = await routed('The seal is checked.\nVerdict: approve', ['Done.'], {
    setup: (r) => { r.conv.plan.exec({ action: 'add', text: 'seal the valve', source: '<no source>' }); },
  });
  // The checklist input is the draft answer, then the plan block the system prompt
  // draws — the reviewer checks the plan's items beside the answer.
  const block = planBlock(rig.conv.plan.snapshot(), rig.conv.plan.promises());
  expect(block).toContain('seal the valve');
  expect(firstUser(sub.requests[0]!)).toBe(`The person's task: ${REVIEW_BODY}\n\n${AGENT_FOLLOW_UP}\nDone.\n\n${block}`);
});

test('a needs-fixes verdict is named as it stands — no second run, no repair loop', async () => {
  const { rig, sub } = await routed('The seal is unchecked.\nVerdict: needs fixes: the seal is unchecked', ['Done.']);
  expect(spawned(rig)).toEqual(['reviewer']);
  expect(sub.requests).toHaveLength(1);
  expect(rig.conv.content).toBe(`Done.\n\n${nameVerdict({ kind: 'needs-fixes', text: 'the seal is unchecked' }, 'reviewer')}`);
});

test('a review that leaves no verdict line bounces the claim, naming the rule', async () => {
  const { rig, sub } = await routed('The seal looks fine to me.', ['Done.', SHELF]);
  expect(spawned(rig)).toEqual(['reviewer']);
  // The bounce is the person's voice in the model's history, and the round it bounced
  // is not the answer: the model answers again on the clamp's shelf.
  expect(rig.sent(-1).some((m) => String(m.content) === bounceOf('the review left no "Verdict:" line'))).toBe(true);
  expect(rig.conv.content).toContain('claimed, not verified');
  expect(rig.conv.content).toBe(SHELF);
  expect(sub.requests).toHaveLength(1);
});

test('no reviewer agent file bounces the claim too', async () => {
  const { rig, sub } = await routed('', ['Done.', SHELF], { file: 'none' });
  expect(spawned(rig)).toEqual([]);
  expect(sub.requests).toHaveLength(0);
  expect(rig.sent(-1).some((m) => String(m.content) === bounceOf('no reviewer agent file'))).toBe(true);
  expect(rig.conv.content).toBe(SHELF);
});

test('a second claim in the same turn bounces the standing rule — one reviewer run exactly', async () => {
  const { rig, sub } = await routed('The seal looks fine to me.', ['Done.', 'Done.', SHELF]);
  // The one run the seat may spend is spent: the next claim is bounced on the standing
  // rule, never routed again.
  expect(spawned(rig)).toEqual(['reviewer']);
  expect(sub.requests).toHaveLength(1);
  expect(rig.conv.content).toBe(SHELF);
});

test('a reviewer file the person never started bounces the claim — nothing runs', async () => {
  const { rig, sub } = await routed('', ['Done.', SHELF], { file: 'untrusted' });
  // The named-agent path's trust rule holds the seat too: a file nobody has vetted at
  // this content reads as no file and takes its bounce why.
  expect(spawned(rig)).toEqual([]);
  expect(sub.requests).toHaveLength(0);
  expect(rig.sent(-1).some((m) => String(m.content) === bounceOf('no reviewer agent file'))).toBe(true);
  expect(rig.conv.content).toBe(SHELF);
});

test('a reviewer file with a required parameter nothing fills bounces the claim — nothing runs', async () => {
  const doc = `---\ndescription: checks work against the design and ends with a verdict\nparams: ticket\n---\nYou are the reviewer. Check {{ticket}} and end your report on a Verdict: line.\n`;
  const { rig, sub } = await routed('', ['Done.', SHELF], { doc });
  // The seat takes no arguments: the named-agent path refuses a required parameter it
  // cannot fill, and so does the seat — the same bounce why as no file.
  expect(spawned(rig)).toEqual([]);
  expect(sub.requests).toHaveLength(0);
  expect(rig.sent(-1).some((m) => String(m.content) === bounceOf('no reviewer agent file'))).toBe(true);
  expect(rig.conv.content).toBe(SHELF);
});

test('a skill the reviewer file names is preloaded into its system prompt, after the skills index, never its task message', async () => {
  const doc = `---\ndescription: checks work against the design and ends with a verdict\nskills: review-notes\nwrites: deny\n---\n${REVIEW_BODY}\n`;
  const { rig, sub } = await routed('The seal is checked.\nVerdict: approve', ['Done.'], {
    doc,
    setup: (r) => writeSkill(r, 'review-notes', 'THE-REVIEW-NOTES'),
  });
  expect(spawned(rig)).toEqual(['reviewer']);
  const prompt = firstUser(sub.requests[0]!);
  const sys = system(sub.requests[0]!);
  // The named skill's framed body rides the SYSTEM prompt, after the skills index — the
  // same place the named-agent path puts it; the task message stays the body alone.
  expect(prompt).not.toContain('THE-REVIEW-NOTES');
  expect(sys).toContain('THE-REVIEW-NOTES');
  expect(sys.indexOf('THE-REVIEW-NOTES')).toBeGreaterThan(sys.indexOf('Skills you can load'));
  expect(rig.conv.content).toBe(`Done.\n\n${nameVerdict({ kind: 'approve', text: '' }, 'reviewer')}`);
});


test('a reviewer file under a scope with skills-list: preloads the scope\'s skills into its system prompt and the journal carries the note', async () => {
  const plug = pluginWithSkill('tk', 'ticket', 'TICKET-BODY');
  const scopeText = '---\ninclude: global\nskills-list: tk/ticket\n---\n';
  const doc = `---\ndescription: checks work against the design and ends with a verdict\nwrites: deny\nscope: journal\n---\n${REVIEW_BODY}\n`;
  const { rig, sub } = await routed('The seal is checked.\nVerdict: approve', ['Done.'], {
    doc,
    setup: (r) => {
      scopedReviewer(r, 'journal', scopeText, doc);
      (r.services as unknown as { agentPlugins: () => unknown }).agentPlugins = () => [{ name: 'tk', dir: plug }];
    },
  });
  expect(spawned(rig)).toEqual(['reviewer']);
  const prompt = firstUser(sub.requests[0]!);
  const sys = system(sub.requests[0]!);
  expect(prompt).not.toContain('TICKET-BODY');
  expect(sys).toContain('TICKET-BODY');
  expect(sys.indexOf('TICKET-BODY')).toBeGreaterThan(sys.indexOf('Skills you can load'));
  const notes = rig.journal().filter((e) => e.t === 'row' && e.role === 'note').map((e) => String(e.text));
  expect(notes).toContain('@reviewer: skills preloaded — tk/ticket (scope journal)');
  expect(rig.conv.content).toBe(`Done.\n\n${nameVerdict({ kind: 'approve', text: '' }, 'reviewer')}`);
});

test('a reviewer file whose scope preloads nothing carries the ignored-skills note in the journal', async () => {
  const scopeText = '---\ninclude: global\nskills: none\n---\n';
  const doc = `---\ndescription: checks work against the design and ends with a verdict\nwrites: deny\nscope: quiet\nskills: review-notes\n---\n${REVIEW_BODY}\n`;
  const { rig, sub } = await routed('The seal is checked.\nVerdict: approve', ['Done.'], {
    doc,
    setup: (r) => {
      scopedReviewer(r, 'quiet', scopeText, doc);
      writeSkill(r, 'review-notes', 'THE-REVIEW-NOTES');
    },
  });
  expect(spawned(rig)).toEqual(['reviewer']);
  expect(firstUser(sub.requests[0]!)).not.toContain('THE-REVIEW-NOTES');
  const notes = rig.journal().filter((e) => e.t === 'row' && e.role === 'note').map((e) => String(e.text));
  expect(notes).toContain("@reviewer: skills ignored — the scope's mode is none");
  expect(rig.conv.content).toBe(`Done.\n\n${nameVerdict({ kind: 'approve', text: '' }, 'reviewer')}`);
});

// ── the seat the person holds ──────────────────────────────────────────────────

test('ask asks before routing — y runs the seat, n leaves the answer untouched', async () => {
  const report = 'The seal is checked.\nVerdict: approve';
  // y: the seat is offered, the person takes it, and the routed verdict is named.
  const yes = await routed(report, ['Done.'], { reviewer: 'ask', consent: true });
  expect(spawned(yes.rig)).toEqual(['reviewer']);
  expect(yes.sub.requests).toHaveLength(1);
  expect(yes.rig.conv.content).toBe(`Done.\n\n${nameVerdict({ kind: 'approve', text: '' }, 'reviewer')}`);
  // n: the person keeps the seat — nothing spawns and the draft lands exactly as written,
  // with no naming line under it.
  const no = await routed(report, ['Done.'], { reviewer: 'ask', consent: false });
  expect(spawned(no.rig)).toEqual([]);
  expect(no.sub.requests).toHaveLength(0);
  expect(no.rig.conv.content).toBe('Done.');
  expect(no.rig.journal().filter((e) => e.t === 'answer').at(-1)?.text).toBe('Done.');
});

// ── the seat is the session's ─────────────────────────────────────────────────

test('a child conversation\'s claim-shaped answer is fixed untouched — no spawn, no naming line, no question', async () => {
  const model = new ScriptedModel();
  const sub = checkScript(model, 'check that');
  sub.script([{ text: 'Done.' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false, reviewer: 'on' } });
  writeReviewer(rig, REVIEW_DOC);
  rig.registry.show(rig.conv);
  const id = rig.conv.journal({ t: 'row', role: 'user', text: 'check it' }, { person: true });
  const started = rig.conv.startChild({ kind: 'subagent', label: 'worker', prompt: 'check that', by: 'model' }, id);
  if ('refused' in started) throw new Error(started.refused);
  const r = await started.run();
  // The seat is the session's: the verdicts record is the tree root's (./conversation.ts,
  // `handTo`), so a child's claim-shaped answer is its result exactly as written — no
  // reviewer run behind it, no naming line under it, no question over it.
  expect(r).toMatchObject({ outcome: 'answer', text: 'Done.' });
  expect(spawned(rig)).toEqual(['worker']);
  expect(rig.pendingIn(started.child)).toBeNull();
  expect(rig.pending()).toBeNull();
  // Its own round, and nothing routed behind it.
  expect(sub.requests).toHaveLength(1);
});

// ── the route keeps the named path's leash ────────────────────────────────────

test('the reviewer file\'s auto cap is set on the routed child — a file at reads leaves it at reads', async () => {
  const modes: string[] = [];
  // The call is the observation, as the named path's own cap test reads it: nothing
  // else may move a child's auto mode here.
  const spy = spyOn(Conversation.prototype, 'setAutoMode').mockImplementation(function (this: Conversation, mode: string) { if (this.parent) modes.push(mode); });
  try {
    // `writes: deny` starts the child at `ask` untouched by inheritance, and the file's
    // `auto: reads` is the only thing that can move it.
    const doc = `---\ndescription: checks work against the design and ends with a verdict\nwrites: deny\nauto: reads\n---\n${REVIEW_BODY}\n`;
    await routed('The seal is checked.\nVerdict: approve', ['Done.'], { doc });
    expect(modes).toEqual(['reads']);
  } finally { spy.mockRestore(); }
});

test('a tool group the reviewer file names and the host does not load is said in a note above the fixed answer', async () => {
  const note = absentGroupsNote('reviewer', ['gitlab']);
  const doc = `---\ndescription: checks work against the design and ends with a verdict\nwrites: deny\ntools: gitlab\n---\n${REVIEW_BODY}\n`;
  const { rig, sub } = await routed('The seal is checked.\nVerdict: approve', ['Done.'], { doc });
  // The named path's absent-groups note (./agent-start.ts) reaches the parent as the
  // tool's reaches the model: on top of the answer the route returns.
  expect(rig.conv.content).toBe(`${note}\n${`Done.\n\n${nameVerdict({ kind: 'approve', text: '' }, 'reviewer')}`}`);
  expect(sub.requests).toHaveLength(1);
});

test('a start the conversation refuses bounces the claim with the file\'s why — the review never ran', async () => {
  const { rig, sub } = await routed('', ['Done.', SHELF], {
    // The seat may hold no reviewer file at all when the conversation refuses the
    // start (`startChild`): nothing ran, and the bounce must not blame a missing
    // `Verdict:` line.
    setup: (r) => { r.conv.startChild = () => ({ refused: 'Background chaining depth exceeded (max 2) — finish this task; do not spawn further background tasks.' }); },
  });
  expect(spawned(rig)).toEqual([]);
  expect(sub.requests).toHaveLength(0);
  expect(rig.sent(-1).some((m) => String(m.content) === bounceOf('no reviewer agent file'))).toBe(true);
  expect(rig.conv.content).toBe(SHELF);
});

test('the seat y/n is a host question — its confirm event carries host: true', async () => {
  const report = 'The seal is checked.\nVerdict: approve';
  const seen: Array<{ host?: true; title: string }> = [];
  const { rig } = await routed(report, ['Done.'], {
    reviewer: 'ask', consent: true,
    setup: (r) => { r.conv.on('confirm', (ev) => { if (ev.request) seen.push({ ...(ev.host ? { host: ev.host } : {}), title: ev.request.title ?? '' }); }); },
  });
  // The settings guard's precedent (./conversation.ts): the host's own y/n is emitted
  // with `host: true` — it closes no pager, and the registry names it as the guard's.
  expect(seen.at(-1)).toMatchObject({ host: true, title: '⚠ Claim the task done? Run the reviewer (y/n)' });
  expect(rig.conv.content).toBe(`Done.\n\n${nameVerdict({ kind: 'approve', text: '' }, 'reviewer')}`);
});
