// A runaway's thinking is kept as a head and a note wherever the turn STORES it — never
// the debris whole (the design's "bounded state"): the journal's `answer`/`step` row and
// the closing `end`, the saved `messages[].reasoning` and its `parts` copy — all the same
// capped string, all equal to each other. What the person saw streaming during the round
// is not this task's subject: the rows streamed the raw text live and settle here as the
// stores do. A session the OLD code wrote — a huge raw `reasoning` string, before the
// storage cap — still loads and draws.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { capReasoning } from '../assistant/reasoning-cap.ts';
import { loadSession } from '../assistant/sessions.ts';
import { chatRows, type RowOpts } from '../views/modals.ts';
import type { ChatMsg } from '../assistant/conversation-types.ts';
import { ScriptedModel } from './helpers/scripted';
import { closeRigs, conversationRig } from './helpers/conversation';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; closeRigs(); });

// (a) The unit pin. The head is 8 000 chars, kept byte-identical up to and including it;
// above, the head plus `… [N chars of runaway thinking cut]` with N the exact cut count.
test('capReasoning keeps 8 000 chars byte-identical and cuts the rest behind an exact note', () => {
  expect(capReasoning('')).toBe('');
  expect(capReasoning('one thought')).toBe('one thought');
  const at = 'x'.repeat(8_000);
  expect(capReasoning(at)).toBe(at);
  expect(capReasoning(`${at}y`)).toBe(`${at}\n… [1 chars of runaway thinking cut]`);
  expect(capReasoning(`${at}yyyyyyyyyyyyyyyyyyyyy`)).toBe(`${at}\n… [21 chars of runaway thinking cut]`);
  // The incident's size: the same head, and the count names the whole rest.
  expect(capReasoning('w'.repeat(198_861))).toBe(`${'w'.repeat(8_000)}\n… [190861 chars of runaway thinking cut]`);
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
