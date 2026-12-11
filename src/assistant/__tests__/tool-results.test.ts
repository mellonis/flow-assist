import { describe, expect, test } from 'bun:test';
import type { ChatMessage } from '../agent';
import { bulkyItems, hashOf, itemId, isStubbed } from '../recall';
import { findToolResult, cutRouteFor, journalCallRaw, keptRaw, RAW_MAX, RAW_OMITTED, RAW_RESULT, resultData, toolReturn } from '../tool-results';
import { keptResultItems } from '../recall-kept';
import { TOOL_RESULT_MAX_CHARS_CEILING } from '../tool-result-cap';
import { SHED } from '../conversation-types';
import type { JournalEvent } from '../journal';

const call = (id: string, name: string, args: unknown = {}): ChatMessage => ({ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
const result = (id: string, content: string, extra: Record<string, unknown> = {}): ChatMessage => ({ role: 'tool', tool_call_id: id, content, ...extra });

describe('findToolResult', () => {
  test('the text after the OK tag, and the tool that returned it', () => {
    const h = [call('c1', 'get_poem'), result('c1', 'OK: a b')];
    expect(findToolResult(h, 'c1')).toEqual({ ok: true, id: 'c1', tool: 'get_poem', text: 'a b' });
  });

  test('the whole result kept beside a cut one wins over the cut content', () => {
    const h = [call('c1', 'get_poem'), result('c1', `OK: head\n… [cut: 4000 of 9000 characters — the whole result is kept: recall("${itemId('res', hashOf('the whole text'))}") returns it for one turn, or pipe this call's data to a command (stdinFrom)]\ntail`, { [RAW_RESULT]: 'the whole text' })];
    expect(findToolResult(h, 'c1')).toMatchObject({ ok: true, text: 'the whole text' });
  });

  test('a cut result with nothing whole beside it is refused, not piped cut', () => {
    const h = [call('c1', 'get_poem'), result('c1', 'OK: head\n… [cut: 4000 of 9000 characters — the whole text is kept: pipe this call\'s data to a command (stdinFrom) and take the part you need]\ntail')];
    const r = findToolResult(h, 'c1');
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain('c1');
  });

  test('an id that names no call of the conversation is an error naming it', () => {
    const r = findToolResult([call('c1', 'x'), result('c1', 'OK: y')], 'call_9');
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain('"call_9"');
  });

  test('an empty id is an error', () => {
    expect(findToolResult([call('', 'x'), result('', 'OK: y')], '  ').ok).toBe(false);
  });

  test('a failed or declined call is an error naming the id and the tool', () => {
    const h = [call('c1', 'get_poem'), result('c1', 'ERROR: not found'), call('c2', 'run_command'), result('c2', 'DECLINED: no')];
    for (const id of ['c1', 'c2']) {
      const r = findToolResult(h, id);
      expect(r.ok).toBe(false);
      expect(!r.ok && r.error).toContain(`"${id}"`);
    }
    expect((findToolResult(h, 'c1') as { error: string }).error).toContain('get_poem');
  });

  test('a result that is images and no text is not text', () => {
    const h = [call('c1', 'get_shots'), result('c1', 'OK: ', { images: [{ sha256: 'ab', name: 'a.png' }] })];
    const r = findToolResult(h, 'c1');
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain('not text');
  });

  test('a reused id reads the latest result', () => {
    const h = [call('call_0', 'first'), result('call_0', 'OK: one'), call('call_0', 'second'), result('call_0', 'OK: two')];
    expect(findToolResult(h, 'call_0')).toMatchObject({ ok: true, tool: 'second', text: 'two' });
  });

  test('the tool is named as the host names it, not by its wire name', () => {
    const h = [call('c1', 'mcp__get'), result('c1', 'OK: x')];
    expect(findToolResult(h, 'c1', { nameOf: (w) => w.replace('__', ':') })).toMatchObject({ tool: 'mcp:get' });
  });

  test('a recall item id is an alias for the call it stubs', () => {
    const big = `OK: ${'x'.repeat(5000)}`;
    const h = [call('c1', 'get_poem'), result('c1', big)];
    const items = bulkyItems(h, 4096, resultData);
    const id = items[0]!.id;
    expect(id.startsWith('res:')).toBe(true);
    expect(findToolResult(h, id, { items })).toMatchObject({ ok: true, id: 'c1', tool: 'get_poem' });
    expect(findToolResult(h, id.slice(0, 7), { items })).toMatchObject({ ok: true, id: 'c1' });
  });

  test('a recall alias reads the result whose content is the item\'s, not the latest with its id', () => {
    const big = `OK: ${'x'.repeat(5000)}`;
    const h = [call('call_0', 'get_text'), result('call_0', big), call('call_0', 'git_status'), result('call_0', 'OK: clean')];
    const items = bulkyItems(h, 4096, resultData);
    expect(findToolResult(h, items[0]!.id, { items })).toMatchObject({ ok: true, tool: 'get_text', text: 'x'.repeat(5000) });
  });

  test('a result the tool said has no data is refused, naming the id', () => {
    const h = [call('c1', 'mcp_get'), result('c1', 'OK: ERROR from s:get — data from an MCP server…', { [RAW_RESULT]: null })];
    const r = findToolResult(h, 'c1');
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain('"c1"');
    expect(!r.ok && r.error).toContain('no data to pipe');
  });

  test('a result too large to have been kept is refused as too large, never "call again"', () => {
    const h = [call('c1', 'dump'), result('c1', 'OK: head\n… [cut: 40000 of 2000000 characters — the rest was not kept (data over 1 MiB is not kept for piping): run the tool again if you need it]\ntail', { [RAW_OMITTED]: 2_000_000 })];
    const r = findToolResult(h, 'c1');
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain('too large to pipe');
    expect(!r.ok && r.error).not.toContain('again');
  });

  test('content that is not a tagged result and has nothing kept beside it is refused (a stub)', () => {
    const h = [call('c1', 'get_text'), result('c1', '[get_text — 120 lines — recall("res:1234abcd")]')];
    expect(findToolResult(h, 'c1').ok).toBe(false);
  });
});

// A result the cap cut keeps its data beside the message (`RAW_RESULT`): the item the
// recall system holds is that data, and every lookup goes by its hash.
describe('a cut result holds its data', () => {
  const data = 'x'.repeat(60_000);
  const h: ChatMessage[] = [
    call('c1', 'get_report'),
    result('c1', `OK: head\n… [cut: 40000 of 60000 characters — the whole result is kept: recall("${itemId('res', hashOf(data))}") returns it for one turn, or pipe this call's data to a command (stdinFrom)]\ntail`, { [RAW_RESULT]: data }),
  ];
  const items = bulkyItems(h, 4096, resultData);

  test('a res item holds the data, not the cut copy, and is hashed on the data', () => {
    expect(items[0]!.content).toBe(data);
    expect(items[0]!.chars).toBe(data.length);
    expect(items[0]!.id).toBe(`res:${hashOf(data).slice(0, 8)}`);
  });

  test('findToolResult resolves the res alias by the data hash and returns the data', () => {
    expect(findToolResult(h, items[0]!.id, { items })).toMatchObject({ ok: true, text: data });
  });

  test('the direct id lookup finds the kept data — "was kept cut" is a refusal only where nothing was kept', () => {
    expect(findToolResult(h, 'c1')).toMatchObject({ ok: true, text: data });
  });

  test('the early stub fires on the data size, not the cut copy', () => {
    const ai = { toolResultMaxChars: 40_000 }; // bound 80_000
    expect(isStubbed(items[0]!, new Set(), ai)).toBe(false);            // 60k of data, 40k copy
    const bigger = bulkyItems([{ ...h[1], raw: 'x'.repeat(100_000) }], 4096, resultData);
    expect(isStubbed(bigger[0]!, new Set(), ai)).toBe(true);
  });
});

test('cutRouteFor: over RAW_MAX — omitted; the recall tool itself — pipe only; else the data hash', () => {
  const data = 'x'.repeat(1000);
  expect(cutRouteFor('get_report', null)).toEqual({ kind: 'no-data' });
  expect(cutRouteFor('get_report', 'y'.repeat(RAW_MAX + 1))).toEqual({ kind: 'omitted' });
  expect(cutRouteFor('recall', data)).toEqual({ kind: 'pipe' });
  expect(cutRouteFor('get_report', data)).toEqual({ kind: 'recall', recallId: `res:${hashOf(data).slice(0, 8)}` });
});

test('cutRouteFor: past the recall ceiling the pipe is the route, since recall would cut it again', () => {
  expect(cutRouteFor('get_report', 'x'.repeat(TOOL_RESULT_MAX_CHARS_CEILING + 1))).toEqual({ kind: 'pipe' });
});

test("the reminder seam's raw keeps the note's id — the id is the data hash however the content grew", () => {
  const data = 'x'.repeat(60_000);
  const m: ChatMessage = { role: 'tool', tool_call_id: 'c1', content: `OK: ${data}\n\nPLAN REMINDER`, raw: data };
  const [item] = bulkyItems([call('c1', 'get_report'), m], 4096, resultData);
  expect(item!.id).toBe(`res:${hashOf(data).slice(0, 8)}`);
});

test('resultData falls back to the content minus its tag when no data was kept', () => {
  const noData = result('c1', 'OK: the answer in words', { [RAW_RESULT]: null });
  expect(resultData(noData)).toBe('the answer in words');
  const omitted = result('c1', 'OK: head\ntail', { [RAW_OMITTED]: 2_000_000 });
  expect(resultData(omitted)).toBe('head\ntail');
});

describe('toolReturn and keptRaw', () => {
  test('a string is the data; { text, raw } is the text read and the data behind it', () => {
    expect(toolReturn('plain')).toEqual({ detail: 'plain', whole: undefined });
    expect(toolReturn({ text: 'framed', raw: 'bare' })).toEqual({ detail: 'framed', whole: 'bare' });
    expect(toolReturn({ text: 'failed', raw: null })).toEqual({ detail: 'failed', whole: null });
    // An object without a `raw` key is left as it is — JSON, as before.
    expect(toolReturn({ text: 'x', other: 1 })).toEqual({ detail: { text: 'x', other: 1 }, whole: undefined });
    // With images: the image path gets it without `raw`; the text is the data unless `raw` says.
    expect(toolReturn({ text: 't', images: [] })).toEqual({ detail: { text: 't', images: [] }, whole: 't' });
    expect(toolReturn({ text: 't', images: [], raw: 'r' })).toEqual({ detail: { text: 't', images: [] }, whole: 'r' });
  });

  test('kept only when the content is not the data plus the tag, and only up to the ceiling', () => {
    expect(keptRaw('OK: abc', 'abc')).toEqual({});
    expect(keptRaw('OK: framed', 'abc')).toEqual({ [RAW_RESULT]: 'abc' });
    expect(keptRaw('OK: framed', null)).toEqual({ [RAW_RESULT]: null });
    expect(keptRaw('OK: cut', 'y'.repeat(RAW_MAX + 1))).toEqual({ [RAW_OMITTED]: RAW_MAX + 1 });
  });
});

describe('journalCallRaw', () => {
  const callRow = (id: string, raw: unknown, extra: Record<string, unknown> = {}): JournalEvent =>
    ({ t: 'call', id, name: 'get_poem', args: {}, outcome: 'ok', result: 'OK: framed', ...(raw === undefined ? {} : { raw }), ...extra });

  test("a child's call row is never read as this conversation's data", () => {
    // Provider ids repeat, and a child's lines ride the same file tagged, later.
    const rows = [callRow('call_0', 'our bytes'), callRow('call_0', "a child's bytes", { task: 'worker' })];
    expect(journalCallRaw(rows, 'call_0')).toBe('our bytes');
    // With no line of our own there is nothing — never the child's bytes.
    expect(journalCallRaw([callRow('call_0', "a child's bytes", { subagent: 'helper' })], 'call_0')).toBeNull();
  });

  test('a task reads its own tagged lines alone', () => {
    const rows = [
      callRow('call_0', "the session's bytes"),
      callRow('call_0', 'our bytes', { task: 'worker' }),
      callRow('call_0', "a sibling's bytes", { task: 'other' }),
    ];
    expect(journalCallRaw(rows, 'call_0', { task: 'worker' })).toBe('our bytes');
  });

  test('a line whose data the journal dropped is not the omission note', () => {
    const note = "[not kept: 5 MB — over the journal's 4 MB line bound]";
    expect(journalCallRaw([callRow('call_0', note, { omitted: { raw: 5 * 1024 * 1024 } })], 'call_0')).toBeNull();
    // A note on the result field says nothing about the data of a row whose raw the journal kept.
    expect(journalCallRaw([callRow('call_0', 'our bytes', { omitted: { result: 9 } })], 'call_0')).toBe('our bytes');
  });

  test('an unframed shed result pipes its bytes from the journal result line', () => {
    const ours = [{ t: 'call', id: 'call_0', name: 'w', result: 'THE WHOLE DETAIL' }];
    expect(journalCallRaw(ours, 'call_0', null, undefined, 'w')).toBe('THE WHOLE DETAIL');
  });

  test('a row whose result the journal replaced is refused, never the note', () => {
    const ours = [{ t: 'call', id: 'call_0', name: 'w', result: '[not kept: 9000 — over the journal\'s 4 MB line bound]', omitted: { result: 9000 } }];
    expect(journalCallRaw(ours, 'call_0', null, undefined, 'w')).toBeNull();
  });

  test("a shed result pipes only the conversation's own line; a child's is refused in words", () => {
    const history = [call('call_0', 'get_poem'), result('call_0', 'OK: framed', { [SHED]: { raw: 6 } })];
    const ours = [callRow('call_0', 'our bytes')];
    expect(findToolResult(history, 'call_0', { journalRaw: (id) => journalCallRaw(ours, id) })).toMatchObject({ ok: true, text: 'our bytes' });
    const childOnly = [callRow('call_0', "a child's bytes", { task: 'worker' })];
    const refused = findToolResult(history, 'call_0', { journalRaw: (id) => journalCallRaw(childOnly, id) });
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.error).toContain('let go');
    expect(!refused.ok && refused.error).not.toContain("a child's bytes");
  });

  test('two children named alike never cross-read under one id: the tool name tells their calls apart', () => {
    const history = [call('call_0', 'get_poem'), result('call_0', 'OK: framed', { [SHED]: { raw: 6 } })];
    // Same label, same reused id — the tool each call ran is the rest of its identity.
    const rows = [
      callRow('call_0', 'our bytes', { task: 'worker', name: 'get_poem' }),
      callRow('call_0', "the other worker's bytes", { task: 'worker', name: 'git_status' }),
    ];
    expect(journalCallRaw(rows, 'call_0', { task: 'worker' }, undefined, 'get_poem')).toBe('our bytes');
    const found = findToolResult(history, 'call_0', { journalRaw: (id, name) => journalCallRaw(rows, id, { task: 'worker' }, undefined, name) });
    expect(found).toMatchObject({ ok: true, text: 'our bytes' });
    // Where the name fits no line, the answer is words, never the other call's bytes.
    const otherOnly = [callRow('call_0', "the other worker's bytes", { task: 'worker', name: 'git_status' })];
    const refused = findToolResult(history, 'call_0', { journalRaw: (id, name) => journalCallRaw(otherOnly, id, { task: 'worker' }, undefined, name) });
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.error).toContain('let go');
    expect(!refused.ok && refused.error).not.toContain("the other worker's bytes");
  });

  test('two lines fitting the id and the name alike are a tie: no bytes answer it', () => {
    const rows = [
      callRow('call_0', 'first bytes', { task: 'worker' }),
      callRow('call_0', 'second bytes', { task: 'worker' }),
    ];
    expect(journalCallRaw(rows, 'call_0', { task: 'worker' }, undefined, 'get_poem')).toBeNull();
  });
});

// What the host kept answers where the message is gone — /compact emptied the history
// (./recall-kept.ts): a kept `res` item's content IS the data of the call it names, so
// the pipe route a cut note names survives the compaction.
describe('a kept result pipes after the message is gone', () => {
  const data = 'k'.repeat(60_000);
  const kept = keptResultItems([{ t: 'call', id: 'c1', name: 'get_report', args: { path: 'q' }, outcome: 'ok', result: data, raw: data }], null, 4096);

  test('the res id pipes the kept data — an empty history, the kept record alone', () => {
    expect(findToolResult([], kept[0]!.id, { kept })).toMatchObject({ ok: true, id: 'c1', tool: 'get_report', text: data });
    expect(findToolResult([], kept[0]!.id.slice(0, 7), { kept })).toMatchObject({ ok: true, id: 'c1' });
  });

  test("the call id names its kept result too — the cut note's pipe route works after /compact", () => {
    expect(findToolResult([], 'c1', { kept })).toMatchObject({ ok: true, id: 'c1', tool: 'get_report', text: data });
  });

  test('the source tool is named as the host names it', () => {
    const mcp = keptResultItems([{ t: 'call', id: 'c1', name: 'mcp__get', args: {}, outcome: 'ok', result: data }], null, 4096);
    expect(findToolResult([], 'c1', { kept: mcp, nameOf: (w) => w.replace('__', ':') })).toMatchObject({ tool: 'mcp:get' });
  });

  test('an id nothing kept names is the standard refusal, byte for byte', () => {
    expect(findToolResult([], 'call_9', { kept })).toEqual({ ok: false, error: 'no tool call "call_9" in this conversation — give the id of an earlier call that returned text' });
  });

  test('a call keeping its raw and its result both is a tie by call id: the candidates named, never one of their bytes', () => {
    const both = keptResultItems([{ t: 'call', id: 'c2', name: 'w', args: {}, outcome: 'ok', result: 'f'.repeat(5000), raw: 'r'.repeat(5000) }], null, 4096);
    expect(both).toHaveLength(2);
    const r = findToolResult([], 'c2', { kept: both });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain(both[0]!.id);
    expect(!r.ok && r.error).toContain(both[1]!.id);
    // The res id of either is exact and pipes its own bytes.
    const rawItem = both.find((i) => i.content === 'r'.repeat(5000))!;
    const resultItem = both.find((i) => i.content === 'f'.repeat(5000))!;
    expect(findToolResult([], rawItem.id, { kept: both })).toMatchObject({ ok: true, text: 'r'.repeat(5000) });
    expect(findToolResult([], resultItem.id, { kept: both })).toMatchObject({ ok: true, text: 'f'.repeat(5000) });
  });
});
