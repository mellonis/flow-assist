// A round's thinking is kept as a head and a note wherever the turn STORES it — never
// the debris whole (the design's "bounded state"): the journal's `answer`/`step` row and
// the closing `end`, the saved `messages[].reasoning` and its `parts` copy — all the same
// capped string, all equal to each other, the note naming a runaway only where the
// round's guard tripped. What the person saw streaming during the round
// is not this task's subject: the rows streamed the raw text live and settle here as the
// stores do. A session the OLD code wrote — a huge raw `reasoning` string, before the
// storage cap — still loads and draws.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { capReasoning } from '../assistant/reasoning-cap.ts';
import { rowOf, exportMarkdown } from '../assistant/journal.ts';
import { loadSession } from '../assistant/sessions.ts';
import { loopLine } from '../assistant/oneshot.ts';
import { childResultBody } from '../assistant/conversation-types.ts';
import { REASONING_MAX_CHARS } from '../assistant/agent.ts';
import { LOOP_MIN_RUN } from '../assistant/loop-guard.ts';
import { chatRows, type RowOpts } from '../views/modals.ts';
import type { ChatMsg } from '../assistant/conversation-types.ts';
import { ScriptedModel } from './helpers/scripted';
import { closeRigs, conversationRig } from './helpers/conversation';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; closeRigs(); });

// (a) The unit pin. The head is 8 000 chars, kept byte-identical up to and including it;
// above, the head plus a note with N the exact cut count. The note claims a runaway only
// where the round's guard tripped (`tripped`); with no verdict it is `thinking cut`.
test('capReasoning keeps 8 000 chars byte-identical and cuts the rest behind an exact note', () => {
  expect(capReasoning('')).toBe('');
  expect(capReasoning('one thought')).toBe('one thought');
  const at = 'x'.repeat(8_000);
  expect(capReasoning(at)).toBe(at);
  expect(capReasoning(`${at}y`)).toBe(`${at}\n… [1 chars of thinking cut]`);
  expect(capReasoning(`${at}yyyyyyyyyyyyyyyyyyyyy`)).toBe(`${at}\n… [21 chars of thinking cut]`);
  // The incident's size: the same head, and the count names the whole rest.
  expect(capReasoning('w'.repeat(198_861))).toBe(`${'w'.repeat(8_000)}\n… [190861 chars of thinking cut]`);
  // The same heads and counts, the runaway named only for a tripped round.
  expect(capReasoning(`${at}y`, true)).toBe(`${at}\n… [1 chars of runaway thinking cut]`);
  expect(capReasoning('w'.repeat(198_861), true)).toBe(`${'w'.repeat(8_000)}\n… [190861 chars of runaway thinking cut]`);
});

// (a2) Idempotence: a store fed a capped string — the import of a session the new code
// wrote — gets it back unchanged. The note is never doubled and its count is never
// re-derived over the tail it already lives in.
test('capReasoning keeps an already-capped text exactly as it is', () => {
  const once = `${'x'.repeat(8_000)}\n… [2000 chars of thinking cut]`;
  expect(capReasoning(once)).toBe(once);
  const tripped = `${'y'.repeat(8_000)}\n… [2000 chars of runaway thinking cut]`;
  expect(capReasoning(tripped)).toBe(tripped);
  expect(capReasoning(tripped, true)).toBe(tripped);
  expect(capReasoning(capReasoning('z'.repeat(10_000), true))).toBe(capReasoning('z'.repeat(10_000), true));
});

// (b) The runaway run. The guard keeps 24 000 chars of the stream (one delta here), and
// every STORE of that round's thinking stands as the same capped string: the journal
// `answer` row, the message in the conversation's own list, and — saved — the state
// file's `messages[].reasoning` and its `parts` copy. Equal to each other: no unbounded
// second copy beside the capped one.
function salad(len: number): string {
  let s = '';
  for (let i = 0; s.length < len; i++) s += `${i.toString(36)},`;
  return s.slice(0, len);
}
const RUNAWAY = salad(24_005);
// The round keeps the head the guard cut at 24 000; the stores keep 8 000 of it and say
// what they dropped.
const CAPPED = `${salad(24_000).slice(0, 8_000)}\n… [16000 chars of runaway thinking cut]`;

test('a runaway run stores one capped string everywhere, the copies equal', async () => {
  const model = new ScriptedModel();
  model.script([{ thinking: RUNAWAY, signature: 'sig' }, { text: 'The answer.' }]);
  const rig = conversationRig(model);
  await rig.conv.send('go on');
  // The journal's `answer` row — not 198k, not the 24 000-char kept head.
  const row = rig.journal().find((e) => e.t === 'answer')!;
  expect(String(row.reasoning)).toBe(CAPPED);
  // The message in the conversation's own list (what a save writes).
  const msg = rig.conv.rows().find((m) => m.role === 'assistant' && m.reasoning)!;
  expect(String(msg.reasoning)).toBe(CAPPED);
  const parts = (msg.parts ?? []).filter((p) => p.kind === 'reasoning').map((p) => (p as { text: string }).text).join('');
  expect(parts).toBe(CAPPED);
  // The SAVED message and its parts copy — the same string again.
  rig.conv.save();
  const saved = rig.sessionFile()!;
  const stored = saved.messages.find((m) => m.role === 'assistant')!;
  expect(String(stored.reasoning)).toBe(CAPPED);
  const savedParts = ((stored.parts as { kind?: string; text?: string }[] | undefined) ?? [])
    .filter((p) => p.kind === 'reasoning').map((p) => String(p.text ?? '')).join('');
  expect(savedParts).toBe(CAPPED);
  // All four are the one string — the debris is nowhere in the state file.
  expect(String(row.reasoning)).toBe(String(stored.reasoning));
  expect(String(stored.reasoning)).not.toBe(RUNAWAY.slice(0, 24_000));
});

// (b2) A HEALTHY round whose thinking is over the head — no run, no trip — stores the
// head and a note that claims no runaway: the word is only for a round whose guard
// tripped.
test('a healthy round over the head keeps the head and claims no runaway', async () => {
  const model = new ScriptedModel();
  model.script([{ thinking: salad(10_500), signature: 'sig' }, { text: 'The answer.' }]);
  const rig = conversationRig(model);
  await rig.conv.send('go on');
  const CAPPED_HEALTHY = `${salad(10_500).slice(0, 8_000)}\n… [2500 chars of thinking cut]`;
  const row = rig.journal().find((e) => e.t === 'answer')!;
  expect(String(row.reasoning)).toBe(CAPPED_HEALTHY);
  expect(String(row.reasoning)).not.toContain('runaway');
  expect(rig.journal().find((e) => e.t === 'end')!).not.toHaveProperty('looped');
  const msg = rig.conv.rows().find((m) => m.role === 'assistant' && m.reasoning)!;
  expect(String(msg.reasoning)).toBe(CAPPED_HEALTHY);
  expect((msg.parts ?? []).filter((p) => p.kind === 'reasoning').map((p) => (p as { text: string }).text).join('')).toBe(CAPPED_HEALTHY);
});

// (b3) A round cut off mid-thought (Esc): it never reached its commit, and the settle at
// the turn's end stores its thinking capped and equal everywhere — the closing `end` row
// and the message with its `parts` copy. The note claims no runaway either: this round
// was stopped, its guard never tripped.
test('a round cut off mid-thought settles every store capped and equal', async () => {
  const model = new ScriptedModel();
  model.script([{ thinking: salad(10_500), signature: 'sig' }, { hold: true }, { text: 'never surfaced' }]);
  const rig = conversationRig(model);
  const turn = rig.conv.send('go on');
  await rig.until(() => model.held);
  expect(rig.conv.stop('')).toBe(true); // Esc mid-thought
  await turn;
  const CAPPED_CUT = `${salad(10_500).slice(0, 8_000)}\n… [2500 chars of thinking cut]`;
  const end = rig.journal().find((e) => e.t === 'end')!;
  expect(String(end.reasoning)).toBe(CAPPED_CUT);
  const msg = rig.conv.rows().find((m) => m.role === 'assistant' && m.reasoning)!;
  expect(String(msg.reasoning)).toBe(CAPPED_CUT);
  expect((msg.parts ?? []).filter((p) => p.kind === 'reasoning').map((p) => (p as { text: string }).text).join('')).toBe(CAPPED_CUT);
});

// (c) The compatibility pin. A session file the OLD code wrote — one `reasoning` field,
// raw and huge, no parts — still loads (loading never rejects or cuts an oversized text)
// and its message still draws.
test('a session the old code wrote — a huge raw reasoning — still loads and draws', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-reasoning-storage-')));
  try {
    const raw = Array.from({ length: 3_000 }, (_, i) => `let me weigh this step ${i}.`).join('\n');
    fs.writeFileSync(path.join(dir, '2026-11-01T10-00-00-abcd.json'), JSON.stringify({
      version: 1, id: '2026-11-01T10-00-00-abcd', title: 'the old runaway', createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-01T10:05:00.000Z',
      messages: [
        { role: 'user', content: 'go on' },
        { role: 'assistant', content: '(The host stopped this turn because my thinking ran away and was cut before any answer was written.)', reasoning: raw, duration: 1_200, endedAt: 1_762_000_000_000 },
      ],
      api: [], summary: '', plan: [], usage: null, prompts: [], draft: '', tools: [], closed: true,
    }));
    const s = loadSession(dir, '2026-11-01T10-00-00-abcd');
    expect(s).not.toBeNull();
    const m = s!.messages.find((x) => x.role === 'assistant')!;
    // The load neither rejects nor cuts the oversized text.
    expect(String(m.reasoning)).toBe(raw);
    // The message draws: the thought's block is folded open and its body laid out.
    const o: RowOpts = { wrap: 60, folds: { open: true, except: new Set() }, viewLines: 20, notes: 'open', detailsKey: '^o', renderers: {}, now: 0, palette: {} };
    const rows = chatRows(s!.messages as ChatMsg[], o);
    expect(rows.some((r) => r.reasonHeader === true)).toBe(true);
    const drawn = rows.flatMap((r) => (r.spans ?? []).map((sp) => String(sp.text ?? '')));
    expect(drawn.some((line) => line.includes('weigh'))).toBe(true);
    expect(rows.length).toBeGreaterThan(50);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// (d) The import path's own store: the row the host journals FOR a message — an old
// session with no journal beside it, `/export` — carries capped thinking, never the raw
// blob. The verdict follows the THINKING's own record (`channel`): only a thinking trip
// names its runaway; a message that just carries a run elsewhere keeps the neutral note.
// A copy that already carries a note stays as it is — a re-journal never re-counts it.
test('rowOf stores capped thinking and keeps an already-capped text as it is', () => {
  const raw = salad(90_000);
  const plain = rowOf({ role: 'assistant', content: 'the answer', reasoning: raw }, {} as never)!;
  expect(String((plain as { reasoning?: unknown }).reasoning)).toBe(`${raw.slice(0, 8_000)}\n… [82000 chars of thinking cut]`);
  const noteOf = (m: Record<string, unknown>) => String((rowOf({ role: 'assistant', content: 'the answer', reasoning: raw, ...m }, {} as never)! as { reasoning?: unknown }).reasoning);
  expect(noteOf({ looped: 5 })).toBe(`${raw.slice(0, 8_000)}\n… [82000 chars of thinking cut]`);
  expect(noteOf({ looped: 5, channel: 'answer' })).toBe(`${raw.slice(0, 8_000)}\n… [82000 chars of thinking cut]`);
  expect(noteOf({ looped: 5, channel: 'reasoning' })).toBe(`${raw.slice(0, 8_000)}\n… [82000 chars of runaway thinking cut]`);
  const noted = rowOf({ role: 'assistant', content: 'the answer', reasoning: CAPPED }, {} as never)!;
  expect(String((noted as { reasoning?: unknown }).reasoning)).toBe(CAPPED);
});

// (d2) The verdict is the THINKING guard's, not any channel's: an answer loop whose
// round streamed healthy long thinking stores the head and the NEUTRAL note — the
// thinking never ran away — and the `end` itself stays on the answer channel. The
// chat's warn line goes on naming it as the answer's, byte-identical.
test('an answer-loop turn stores neutral thinking and keeps its warn line', async () => {
  const model = new ScriptedModel();
  model.script([{ thinking: salad(10_500), signature: 'sig' }, { text: `ok. ${'loop '.repeat(200)}` }]);
  const rig = conversationRig(model);
  await rig.conv.send('go on');
  const CAPPED_HEALTHY = `${salad(10_500).slice(0, 8_000)}\n… [2500 chars of thinking cut]`;
  const row = rig.journal().find((e) => e.t === 'answer')!;
  expect(String(row.reasoning)).toBe(CAPPED_HEALTHY);
  expect(String(row.reasoning)).not.toContain('runaway');
  const end = rig.journal().find((e) => e.t === 'end')!;
  expect(end.channel).toBe('answer');
  const o: RowOpts = { wrap: 200, folds: { open: true, except: new Set() }, viewLines: 20, notes: 'open', detailsKey: '^o', renderers: {}, now: 0, palette: {} };
  const drawn = chatRows(rig.conv.rows() as ChatMsg[], o).flatMap((r) => (r.spans ?? []).map((sp) => String(sp.text ?? ''))).join('\n');
  expect(drawn).toContain(`⚠ stopped — the answer was looping (${Number(end.looped)} chars dropped); it is not kept in the model\'s history`);
  expect(drawn).not.toContain('the thinking ran away');
});

// (d3) A thinking runaway's warn line says the thinking — the family's words — and
// never blames the answer.
test("a runaway turn's warn line names the thinking", async () => {
  const model = new ScriptedModel();
  model.script([{ thinking: LOOP_THINK, signature: 'sig' }, { text: 'The answer.' }]);
  const rig = conversationRig(model);
  await rig.conv.send('go on');
  const o: RowOpts = { wrap: 200, folds: { open: true, except: new Set() }, viewLines: 20, notes: 'open', detailsKey: '^o', renderers: {}, now: 0, palette: {} };
  const drawn = chatRows(rig.conv.rows() as ChatMsg[], o).flatMap((r) => (r.spans ?? []).map((sp) => String(sp.text ?? ''))).join('\n');
  const end = rig.journal().find((e) => e.t === 'end')!;
  expect(drawn).toContain(`⚠ stopped — the thinking ran away (${Number(end.looped)} chars dropped); the debris is not kept in the model\'s history`);
  expect(drawn).not.toContain('the answer was looping');
});

// (e) A cap is a SHAPE, not a tail: real text that merely ends in a note-shaped line is
// oversize text and gets cut like any other — the fake tail is never mistaken for a done
// cap and never kept as one.
test('healthy text ending in a note-shaped line is still capped', () => {
  const fake = '\n… [21 chars of thinking cut]';
  const pretense = `${'h'.repeat(10_530 - fake.length)}${fake}`;
  expect(pretense.length).toBe(10_530);
  const capped = capReasoning(pretense);
  expect(capped).toBe(`${pretense.slice(0, 8_000)}\n… [2530 chars of thinking cut]`);
  expect(capped.endsWith(fake)).toBe(false);
  expect(capped.length).toBeLessThanOrEqual(8_050);
});

// (f) The incident's own shape through the import path: an old raw 190 028-class string
// ending in a note-shaped line is re-journaled capped — the whole blob never reaches the
// journal again.
test('rowOf caps a 190 028-class raw even when it ends in a note-shaped line', () => {
  const tail = '\n… [12 chars of thinking cut]';
  const oldRaw = `${'w'.repeat(190_028 - tail.length)}${tail}`;
  expect(oldRaw.length).toBe(190_028);
  const row = rowOf({ role: 'assistant', content: 'the answer', reasoning: oldRaw }, {} as never)!;
  const stored = String((row as { reasoning?: unknown }).reasoning);
  expect(stored).toBe(`${oldRaw.slice(0, 8_000)}\n… [182028 chars of thinking cut]`);
  expect(stored.length).toBeLessThanOrEqual(8_050);
});

// (g) The aggregate a message holds is a row of its own rounds: a capped segment keeps
// its note byte-identical and every later round stands against its own head — a small
// one stays as it was written, an overflowing one caps with its own count.
test('rowOf keeps each note-stopped segment as it was stored', () => {
  const segment = `${'a'.repeat(8_000)}\n… [2500 chars of thinking cut]`;
  // A later round the store left as written (under the head) rides under the capped
  // one unchanged — the first note is never re-counted over the pair.
  const small = 's'.repeat(331);
  const row = rowOf({ role: 'assistant', content: 'the answer', reasoning: segment + small }, {} as never)!;
  expect(String((row as { reasoning?: unknown }).reasoning)).toBe(segment + small);
  expect(String((row as { reasoning?: unknown }).reasoning)).toContain('… [2500 chars of thinking cut]');
  // A later round that overflows the head caps on its own, with its own count.
  const big = 'b'.repeat(9_000);
  const row2 = rowOf({ role: 'assistant', content: 'the answer', reasoning: segment + big }, {} as never)!;
  expect(String((row2 as { reasoning?: unknown }).reasoning)).toBe(`${segment}${'b'.repeat(8_000)}\n… [1000 chars of thinking cut]`);
});

// (h) Telemetry: a runaway that never repeats streams past the hard cap — the `end`
// row's `reasoningChars` is the RAW stream's own count (before the guard's slice and the
// storage caps), not the kept size, and the number the runaway failure line quotes is
// the same number the person reads. The cap caught a stream that never repeated, so
// there is no exact run to report.
test("a runaway turn's end row says how far the thinking ran", async () => {
  const model = new ScriptedModel();
  model.script([{ thinking: RUNAWAY, signature: 'sig' }, { text: 'The answer.' }]);
  const rig = conversationRig(model);
  await rig.conv.send('go on');
  const end = rig.journal().find((e) => e.t === 'end')!;
  expect(end.reasoningChars).toBe(24_005);
  expect(Number(end.reasoningChars)).toBeGreaterThan(REASONING_MAX_CHARS);
  // The same number the failure line reads out loud.
  const quoted = Number(/\((\d+) chars\)/.exec(String(end.failed ?? ''))![1]);
  expect(end.reasoningChars).toBe(quoted);
  expect(end).toHaveProperty('looped');
  expect(end).not.toHaveProperty('maxRepeatRun');
  expect(end.channel).toBe('reasoning');
});

// (i) A runaway that repeats: the `end` row's `maxRepeatRun` is the true run a guard
// reported (the dropped repeats themselves), and the channel names which stream fell
// into it.
const LOOP_THINK = `let me weigh the options. ${'loop '.repeat(200)}`;

test("a thinking loop turn's end row carries the run and the channel", async () => {
  const model = new ScriptedModel();
  model.script([{ thinking: LOOP_THINK, signature: 'sig' }, { text: 'The answer.' }]);
  const rig = conversationRig(model);
  await rig.conv.send('go on');
  const end = rig.journal().find((e) => e.t === 'end')!;
  expect(end.reasoningChars).toBe(1_026); // the whole stream: 26 kept + the 1 000-char run
  expect(Number(end.maxRepeatRun)).toBe(1_000);
  expect(Number(end.maxRepeatRun)).toBeGreaterThanOrEqual(LOOP_MIN_RUN);
  expect(end.channel).toBe('reasoning');
  expect(rig.conv.lastEnd?.channel).toBe('reasoning');
});

// (j) A clean turn carries neither field — and a clean turn with thinking says how far
// it ran and nothing of a run.
test("a clean turn's end row carries neither field", async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Noon.' }]);
  const rig = conversationRig(model);
  await rig.conv.send('what time is it');
  const end = rig.journal().find((e) => e.t === 'end')!;
  expect(end).not.toHaveProperty('reasoningChars');
  expect(end).not.toHaveProperty('maxRepeatRun');
  expect(end).not.toHaveProperty('channel');

  const model2 = new ScriptedModel();
  model2.script([{ thinking: 'Hmm. One and one.', signature: 'sig' }, { text: 'The answer.' }]);
  const rig2 = conversationRig(model2);
  await rig2.conv.send('go on');
  const end2 = rig2.journal().find((e) => e.t === 'end')!;
  expect(end2.reasoningChars).toBe(17);
  expect(end2).not.toHaveProperty('maxRepeatRun');
});

// (k) The channel-blind siblings speak the channel: a thinking trip reads as the
// thinking running away, an answer trip keeps its words byte-identical.
test('loopLine names the channel the stream was cut in', () => {
  const answer = 'flow-assist: the answer was looping (1000 chars dropped) — the loop is not kept in the model\'s history';
  expect(loopLine(1000)).toBe(answer);
  expect(loopLine(1000, 'answer')).toBe(answer);
  expect(loopLine(1000, 'reasoning')).toBe('flow-assist: the thinking ran away (1000 chars dropped) — the debris is not kept in the model\'s history');
});

test('childResultBody names the channel its run ended in', () => {
  expect(childResultBody({ outcome: 'answer', text: 'ok', looped: 405 })).toBe(
    'ok\nthe answer was looping (405 chars dropped) — the loop is not kept in the model\'s history');
  expect(childResultBody({ outcome: 'answer', text: 'ok', looped: 405, channel: 'reasoning' })).toBe(
    'ok\nthe thinking ran away (405 chars dropped) — the debris is not kept in the model\'s history');
});

test('/export says a thinking runaway stopped in its own words, the answer\'s unchanged', () => {
  const events = [{ t: 'start', id: 'x' }, { t: 'end', ms: 1200, looped: 1000, channel: 'reasoning' } as never];
  const md = exportMarkdown(events as never, { title: 't', id: 'x' });
  expect(md).toContain('*stopped (the thinking ran away)*');
  expect(md).not.toContain('the answer looped');
  const answerMd = exportMarkdown([{ t: 'start', id: 'x' }, { t: 'end', ms: 1200, looped: 405 }] as never, { title: 't', id: 'x' });
  expect(answerMd).toContain('*stopped (the answer looped)*');
});
