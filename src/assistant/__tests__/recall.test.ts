// Bulky content — an attached image, a `!command`'s output, a large tool result — is
// sent in full in the turn it arrives in and, once a batch has decided so, as a stub the
// model recalls by id. The arithmetic: which items exist, their ids (content hashes),
// their stubs, when a batch fires, what a stub replaces, and how an id is looked up.
import { describe, expect, test } from 'bun:test';
import crypto from 'node:crypto';
import type { ChatMessage } from '../agent';
import { apiHistory } from '../agent';
import type { ImageRef } from '../images';
import {
  EARLY_STUB_FACTOR, RECALL_DEFAULTS, applyRecall, bulkyItems, createRecallState, decideBatch, earlyStubBound, findItem, hashOf, isStubbed, itemId,
  recallLimits, recallLine, recallResult, saveRecallState, type BulkyItem,
} from '../recall';
import { TOOL_RESULT_MAX_CHARS_CEILING, TOOL_RESULT_MAX_CHARS_DEFAULT, capToolResult, resolveToolResultCap } from '../tool-result-cap';
import { cutRouteFor, resultData } from '../tool-results';
import { keptResultItems } from '../recall-kept';
import { coreTools } from '../../loader/tools-core';

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const image = (over: Partial<ImageRef> = {}): ImageRef => ({ n: 1, name: 'shot.png', path: '/tmp/shot.png', sha256: 'a'.repeat(64), mime: 'image/png', bytes: 100, width: 3384, height: 2078, ...over });
const big = (n = 5000) => Array.from({ length: n / 10 }, (_, i) => `line ${i}`.padEnd(9)).join('\n');

test('the config: on by default, every number defaulted or checked', () => {
  expect(recallLimits(undefined)).toEqual(RECALL_DEFAULTS);
  expect(recallLimits({ recall: { enabled: false } }).enabled).toBe(false);
  expect(recallLimits({ recall: { threshold: 0.3, minChars: 100, everyTurns: 0 } })).toEqual({ enabled: true, threshold: 0.3, minChars: 100, everyTurns: 0 });
  // Out of range or the wrong type — the default, never a silent zero.
  expect(recallLimits({ recall: { threshold: 7, minChars: -1, everyTurns: 'x' } })).toEqual(RECALL_DEFAULTS);
});

test('an id is the kind and the first 8 hex of the content\'s sha256', () => {
  expect(hashOf('brew update')).toBe(sha('brew update'));
  expect(itemId('out', hashOf('x'))).toBe(`out:${sha('x').slice(0, 8)}`);
});

test('bulky items: each image, each !command output, each tool result over the size — identical content once', () => {
  const ref = image();
  const out = 'The person ran a shell command in /w:\n! brew update\n(exit 0 · 24.7 s)\n```\n' + big(1200) + '\n```';
  const resData = big(5000);
  const res = `OK: ${resData}`;
  const api: ChatMessage[] = [
    { role: 'user', content: 'look [Image #1]', images: [ref] },
    { role: 'assistant', content: 'A screenshot.' },
    { role: 'shell', content: out, shell: { command: 'brew update', outcome: 'exit 0', ms: 24_700, lines: 120 } },
    { role: 'user', content: 'read it' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"src/app.ts"}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: res },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c2', type: 'function', function: { name: 'datetime', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c2', content: 'OK: noon' }, // small — never bulky
    { role: 'assistant', content: 'Done.' },
    // The same image and the same output again: the same ids, listed once.
    { role: 'user', content: 'again [Image #1]', images: [ref] },
    { role: 'shell', content: out, shell: { command: 'brew update', outcome: 'exit 0', ms: 24_700, lines: 120 } },
  ];
  const items = bulkyItems(api, 4096, resultData);
  expect(items.map((i) => i.kind)).toEqual(['img', 'out', 'res']);
  const [img, sh, tool] = items;
  expect(img!.id).toBe(`img:${'a'.repeat(8)}`);
  expect(img!.stub).toBe(`[image shot.png · 3384×2078 — recall("img:aaaaaaaa")]`);
  expect(img!.ref).toBe(ref);
  expect(sh!.id).toBe(itemId('out', hashOf(out)));
  expect(sh!.stub).toBe(`[! brew update — exit 0 · 24s · 120 lines — recall("${sh!.id}")]`);
  expect(sh!.content).toBe(out);
  expect(tool!.id).toBe(itemId('res', hashOf(resData)));
  expect(tool!.stub).toBe(`[read_file src/app.ts — 500 lines — recall("${tool!.id}")]`);
  expect(tool!.content).toBe(resData);
  // A stub carries nothing that changes between requests — the same input, the same text.
  expect(bulkyItems(api, 4096, resultData).map((i) => i.stub)).toEqual(items.map((i) => i.stub));
});

test('a stub is deterministic where the meta is missing, and an image without a size says its name alone', () => {
  const api: ChatMessage[] = [
    { role: 'user', content: 'x', images: [image({ width: undefined, height: undefined })] },
    // `$ ls` — the content a session saved by an older build still holds; the
    // fallback reads the command off it and normalizes the mark.
    { role: 'shell', content: 'The person ran a shell command in /w:\n$ ls\n(exit 0 · 0.1 s)\n```\na\nb\n```' },
    { role: 'tool', tool_call_id: 'orphan', content: `OK: ${big(5000)}` }, // its call is not in the history
  ];
  const [img, sh, res] = bulkyItems(api, 4096, resultData);
  expect(img!.stub).toBe('[image shot.png — recall("img:aaaaaaaa")]');
  expect(sh!.stub).toBe(`[! ls — 7 lines — recall("${sh!.id}")]`);
  expect(res!.stub).toBe(`[tool result — 500 lines — recall("${res!.id}")]`);
});

test('a recall\'s own result is stubbed as a pointer back to the item it recalled, not as a new item to recall', () => {
  const api: ChatMessage[] = [
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'recall', arguments: '{"id":"out:7d41e0aa"}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: `OK: [recalled out:7d41e0aa — 120 lines]\n${big(5000)}` },
  ];
  const [res] = bulkyItems(api, 4096, resultData);
  // The count is this result's own — the header and the content it carried.
  expect(res!.stub).toBe('[recalled out:7d41e0aa — 501 lines — recall("out:7d41e0aa")]');
});

test('the batch: fires past the threshold or every N turns, takes every eligible item at once, and changes nothing otherwise', () => {
  const limits = { enabled: true, threshold: 0.5, minChars: 4096, everyTurns: 3 };
  const items = [{ id: 'img:1', hash: '1', kind: 'img' as const, stub: '', chars: 0, lines: 0 }, { id: 'out:2', hash: '2', kind: 'out' as const, stub: '', chars: 0, lines: 0 }];
  const s = createRecallState();
  expect(decideBatch(s, items, 0.1, limits)).toBe(false); // turn 1: under the threshold, not the Nth turn
  expect(s.stubbed.size).toBe(0);
  expect(decideBatch(s, items, 0.6, limits)).toBe(true); // over the threshold: both at once
  expect([...s.stubbed]).toEqual(['img:1', 'out:2']);
  expect(s.turns).toBe(0);
  // Over the threshold again with nothing new: no change, so the prefix stays.
  expect(decideBatch(s, items, 0.6, limits)).toBe(false);
  // Every third turn: a new item waits two turns under the threshold, then goes.
  const more = [...items, { id: 'res:3', hash: '3', kind: 'res' as const, stub: '', chars: 0, lines: 0 }];
  expect(decideBatch(s, more, 0.1, limits)).toBe(false);
  expect(decideBatch(s, more, 0.1, limits)).toBe(false);
  expect(decideBatch(s, more, 0.1, limits)).toBe(true);
  expect(s.stubbed.has('res:3')).toBe(true);
  // Off: never.
  const off = createRecallState();
  expect(decideBatch(off, items, 0.9, { ...limits, enabled: false })).toBe(false);
  // everyTurns 0 — the threshold alone.
  const t = createRecallState();
  for (let i = 0; i < 20; i++) expect(decideBatch(t, items, 0.1, { ...limits, everyTurns: 0 })).toBe(false);
});

test('the state saves as plain lists and loads back; anything odd in a saved file is dropped', () => {
  const s = createRecallState({ stubbed: ['img:1', 7, 'out:2'], turns: 4 });
  expect([...s.stubbed]).toEqual(['img:1', 'out:2']);
  expect(s.turns).toBe(4);
  expect(saveRecallState(s)).toEqual({ stubbed: ['img:1', 'out:2'], turns: 4 });
  expect(createRecallState({ stubbed: 'no', turns: -1 })).toMatchObject({ turns: 0 });
  expect(createRecallState(undefined).stubbed.size).toBe(0);
});

test('applyRecall: a stubbed image leaves its message as text, a stubbed output and result become their stubs, the rest is untouched', () => {
  const ref = image();
  const out = 'The person ran a shell command in /w:\n! brew update\n(exit 0 · 24.7 s)\n```\n' + big(1200) + '\n```';
  const res = `OK: ${big(5000)}`;
  const api: ChatMessage[] = [
    { role: 'user', content: 'look [Image #1]', images: [ref] },
    { role: 'assistant', content: 'A screenshot.' },
    { role: 'shell', content: out, shell: { command: 'brew update', outcome: 'exit 0', ms: 24_700, lines: 120 } },
    { role: 'user', content: 'read it' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"src/app.ts"}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: res },
    { role: 'assistant', content: 'Done.' },
  ];
  const items = bulkyItems(api, 4096, resultData);
  const history = apiHistory(api);
  // Nothing stubbed: what apiHistory gave, as it was (the same objects).
  expect(applyRecall(history, items, new Set())).toEqual(history);
  const all = applyRecall(history, items, new Set(items.map((i) => i.id)));
  expect(all[0]).toEqual({ role: 'user', content: `look [Image #1]\n${items[0]!.stub}` });
  expect('images' in all[0]!).toBe(false);
  expect(all[2]).toEqual({ role: 'user', content: items[1]!.stub });
  expect(all[5]).toEqual({ role: 'tool', tool_call_id: 'c1', content: items[2]!.stub });
  expect(all[1]).toBe(history[1]);
  expect(all[3]).toBe(history[3]);
  // Half of it: only the named ids go.
  const some = applyRecall(history, items, new Set([items[1]!.id]));
  expect(some[0]).toBe(history[0]);
  expect(some[2]!.content).toBe(items[1]!.stub);
  expect(some[5]).toBe(history[5]);
  // The history handed in is never changed.
  expect(history[0]!.images).toEqual([ref]);
});

test('applyRecall: a message with two images keeps the one that is not stubbed as an image', () => {
  const a = image({ n: 1, sha256: 'a'.repeat(64) }), b = image({ n: 2, name: 'two.png', sha256: 'b'.repeat(64), width: 10, height: 5 });
  const api: ChatMessage[] = [{ role: 'user', content: '[Image #1] [Image #2]', images: [a, b] }];
  const items = bulkyItems(api, 4096, resultData);
  const [m] = applyRecall(apiHistory(api), items, new Set([items[1]!.id]));
  expect(m).toEqual({ role: 'user', content: '[Image #1] [Image #2]\n[image two.png · 10×5 — recall("img:bbbbbbbb")]', images: [a] });
});

test('findItem: the id, any unique prefix, the hash alone; an ambiguous prefix names the candidates', () => {
  const resHash = sha('a result');
  const items = [
    { id: 'out:7d41e0aa', hash: '7d41e0aa', kind: 'out' as const, stub: '[! a]', chars: 1, lines: 1 },
    { id: 'out:7d99ffff', hash: '7d99ffff', kind: 'out' as const, stub: '[! b]', chars: 1, lines: 1 },
    { id: `res:${resHash.slice(0, 8)}`, hash: resHash, kind: 'res' as const, stub: '[r]', chars: 1, lines: 1 },
  ];
  expect(findItem(items, 'out:7d41e0aa')).toEqual({ ok: true, item: items[0] });
  expect(findItem(items, 'out:7d4')).toEqual({ ok: true, item: items[0] });
  expect(findItem(items, resHash.slice(0, 4))).toEqual({ ok: true, item: items[2] });
  expect(findItem(items, 'res')).toEqual({ ok: true, item: items[2] });
  const amb = findItem(items, 'out:7d');
  expect(amb.ok).toBe(false);
  if (!amb.ok) expect(amb.error).toBe('"out:7d" matches more than one item: out:7d41e0aa [! a]; out:7d99ffff [! b] — give more of the id');
  const none = findItem(items, 'img:1');
  expect(none.ok).toBe(false);
  if (!none.ok) expect(none.error).toContain('nothing matches "img:1"');
  expect(findItem(items, '').ok).toBe(false);
});

test('a kept twin of a live item is not ambiguity', () => {
  const item: BulkyItem = { id: 'res:aaaaaaaa', hash: 'a', kind: 'res', stub: '[a]', chars: 1, lines: 1 };
  expect(findItem([item, { ...item }], item.id)).toMatchObject({ ok: true, item: { id: item.id } });
  expect(findItem([item, { ...item }], item.id.slice(0, 5))).toMatchObject({ ok: true });
});

test('the miss text says kept data survives compaction', () => {
  const none = findItem([], 'res:deadbeef');
  expect(none.ok).toBe(false);
  if (!none.ok) expect(none.error)
    .toBe('nothing matches "res:deadbeef" — an item that was stubbed names its id in its stub, e.g. recall("out:7d41e0aa"); what the host kept comes back even after /compact, so this id is of content the host never kept or has let go');
});

test('bulkyItems keeps one item per message shape of the same data', () => {
  const data = 'z'.repeat(6000);
  const cutCopy = `OK: head\n… [cut: 4000 of 6000 characters — the whole result is kept: recall("${itemId('res', hashOf(data))}") returns it for one turn, or pipe this call's data to a command (stdinFrom)]\ntail`;
  const api: ChatMessage[] = [
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_report', arguments: '{"path":"a"}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: `OK: ${data}` },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c2', type: 'function', function: { name: 'get_report', arguments: '{"path":"b"}' } }] },
    { role: 'tool', tool_call_id: 'c2', content: cutCopy, raw: data },
  ];
  const items = bulkyItems(api, 4096, resultData);
  expect(items.length).toBe(2);
  expect(items[0]!.id).toBe(items[1]!.id);
  expect(items[0]!.contentHash).not.toBe(items[1]!.contentHash);
});

test('findItem answers once for an id shared by two items', () => {
  const shared = 'res:aaaaaaaa';
  const other = 'res:bbbbbbbb';
  const items = [
    { id: shared, hash: 'a', kind: 'res' as const, stub: '[a]', chars: 1, lines: 1 },
    { id: shared, hash: 'a', kind: 'res' as const, stub: '[b]', chars: 1, lines: 1 },
    { id: other, hash: 'b', kind: 'res' as const, stub: '[c]', chars: 1, lines: 1 },
  ];
  // The whole id answers with one item — the first of that id, never "matches more than one".
  expect(findItem(items, shared)).toEqual({ ok: true, item: items[0] });
  // A prefix matching only that id (both of its rows) still answers once.
  expect(findItem(items, 'res:aaa')).toEqual({ ok: true, item: items[0] });
  // Ambiguity counts distinct ids, never rows: one candidate per id.
  const amb = findItem(items, 'res:');
  expect(amb.ok).toBe(false);
  if (!amb.ok) expect(amb.error).toBe('"res:" matches more than one item: res:aaaaaaaa [a]; res:bbbbbbbb [c] — give more of the id');
});

test('applyRecall stubs both shapes of the same data', () => {
  const data = 'z'.repeat(6000);
  const cutCopy = `OK: head\n… [cut: 4000 of 6000 characters — the whole result is kept: recall("${itemId('res', hashOf(data))}") returns it for one turn, or pipe this call's data to a command (stdinFrom)]\ntail`;
  const api: ChatMessage[] = [
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_report', arguments: '{"path":"a"}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: `OK: ${data}` },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c2', type: 'function', function: { name: 'get_report', arguments: '{"path":"b"}' } }] },
    { role: 'tool', tool_call_id: 'c2', content: cutCopy, raw: data },
  ];
  const items = bulkyItems(api, 4096, resultData);
  const out = applyRecall(apiHistory(api), items, new Set([items[0]!.id]));
  expect(out[1]!.content).toBe(items[0]!.stub);
  expect(out[3]!.content).toBe(items[1]!.stub);
});

test('recallResult: text comes back whole under a header; an image comes back as an image, or says why not', () => {
  const out = 'The person ran a shell command in /w:\n! ls\n(exit 0 · 0.1 s)\n```\na\nb\n```';
  const [sh] = bulkyItems([{ role: 'shell', content: out, shell: { command: 'ls', outcome: 'exit 0', ms: 100, lines: 2 } }], 10, resultData);
  expect(recallResult(sh!, {})).toEqual({ ok: true, text: `[recalled ${sh!.id} — 7 lines]\n${out}` });
  const ref = image();
  const [img] = bulkyItems([{ role: 'user', content: 'x', images: [ref] }], 10, resultData);
  expect(recallResult(img!, { resolveImage: () => ({ ok: true, url: 'data:image/png;base64,AAAA' }) })).toEqual({
    ok: true, text: `[recalled ${img!.id} — shot.png · 3384×2078 — sent as an image beside this result, for this turn]`, image: { ref, url: 'data:image/png;base64,AAAA' },
  });
  expect(recallResult(img!, { resolveImage: () => ({ ok: false, why: 'missing' }) })).toEqual({ ok: false, error: 'the image shot.png is no longer at /tmp/shot.png' });
  expect(recallResult(img!, { resolveImage: () => ({ ok: false, why: 'changed' }) })).toEqual({ ok: false, error: 'the image shot.png has changed on disk since it was attached' });
  expect(recallResult(img!, { resolveImage: () => ({ ok: false, why: 'off' }) })).toEqual({ ok: false, error: 'images are off on this machine (ai.images.enabled is false)' });
  expect(recallResult(img!, { resolveImage: () => ({ ok: false, why: 'model' }) })).toEqual({ ok: false, error: 'the image shot.png is not sent — the model takes no images' });
  expect(recallResult(img!, {})).toEqual({ ok: false, error: 'no image can be sent from here' });
});

test('a recalled cut copy says it is', () => {
  const data = 'q'.repeat(6000);
  const copy = capToolResult(`OK: ${data}`, 1000, { kind: 'pipe' });
  const item: BulkyItem = { id: 'res:deadbeef', hash: 'h', kind: 'res', stub: '', chars: copy.length, lines: 1, content: copy };
  const recalled = recallResult(item, {});
  if (!recalled.ok) throw new Error(recalled.error);
  expect(recalled.text).toContain('— a cut copy; its note says what is missing]');
  // Content without a cut note keeps the plain header.
  const whole: BulkyItem = { ...item, content: data };
  const plain = recallResult(whole, {});
  if (!plain.ok) throw new Error(plain.error);
  expect(plain.text).not.toContain('a cut copy');
});

test('the /context line: counts, singular and plural, nothing when there is nothing to say', () => {
  expect(recallLine(0, 0)).toBe('');
  expect(recallLine(1, 0)).toBe('recall: 1 item stubbed · none recalled this turn');
  expect(recallLine(3, 2)).toBe('recall: 3 items stubbed · 2 recalled this turn');
  expect(recallLine(0, 1)).toBe('recall: nothing stubbed · 1 recalled this turn');
});

// ─── Early stubbing — the hard bound ─────────────────────────────────────────
// A tool result at or over the hard bound is stubbed where it stands: its content stays
// in the api (the recall store), and the STUB is what every request past its own call's
// turn carries — no batch decides it. An ordinary bulky result keeps the batched life:
// whole in the turn it arrives, stubbed at a batch.

test('the hard bound is twice the configured cap', () => {
  expect(earlyStubBound({ toolResultMaxChars: 12_000 })).toBe(24_000);
  expect(earlyStubBound(undefined)).toBe(TOOL_RESULT_MAX_CHARS_DEFAULT * 2);
  expect(EARLY_STUB_FACTOR).toBe(2);
});

test('a result at or over the hard bound goes out as a stub at once; one under it waits for a batch', () => {
  const ai = { toolResultMaxChars: 12_000 };
  const bound = earlyStubBound(ai);
  const call = (id: string, chars: number): ChatMessage[] => [
    { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: 'read_file', arguments: '{"path":"big.json"}' } }] },
    { role: 'tool', tool_call_id: id, content: 'OK: ' + 'x'.repeat(chars) },
  ];
  const api = [...call('c1', bound), ...call('c2', bound - 1)];
  const items = bulkyItems(api, 4096, resultData);
  const huge = items.find((i) => i.chars === bound)!;
  const calm = items.find((i) => i.chars === bound - 1)!;
  const history = apiHistory(api);
  const out = applyRecall(history, items, new Set(), ai);
  expect(out[1]!.content).toBe(huge.stub); // the huge one never rides full
  expect(out[3]).toBe(history[3]); // the calm one keeps the batched life
  expect(isStubbed(huge, new Set(), ai)).toBe(true);
  expect(isStubbed(calm, new Set(), ai)).toBe(false);
  expect(isStubbed(calm, new Set([calm.id]), ai)).toBe(true);
  // A batch asks for nothing more for the huge one — the prefix stays as it is — and
  // takes the calm one as it always did.
  const s = createRecallState();
  expect(decideBatch(s, items, 0.9, { enabled: true, threshold: 0.5, minChars: 4096, everyTurns: 0 }, ai)).toBe(true);
  expect([...s.stubbed]).toEqual([calm.id]);
  const after = applyRecall(history, items, s.stubbed, ai);
  expect(after[3]!.content).toBe(calm.stub);
});

// ─── A cut result holds its data ─────────────────────────────────────────────
// The message carries the cut copy as its content; its data rides beside it
// (`RAW_RESULT`). The item, its id and the stub that replaces the message all count
// that data, so a recall returns the tool's own result and a stub still applies.
describe('a cut result holds its data', () => {
  const data = 'x'.repeat(60_000);
  const copy = `OK: head\n… [cut: 40000 of 60000 characters — the whole result is kept: recall("${itemId('res', hashOf(data))}") returns it for one turn, or pipe this call's data to a command (stdinFrom)]\ntail`;
  const h: ChatMessage[] = [
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_report', arguments: '{"path":"big.txt"}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: copy, raw: data },
  ];
  const items = bulkyItems(h, 4096, resultData);
  const item = items[0]!;
  const ai = { toolResultMaxChars: 40_000 };
  const out = 'The person ran a shell command in /w:\n! ls\n(exit 0 · 0.1 s)\n```\na\nb\n```';
  const meta = { command: 'ls', outcome: 'exit 0', ms: 100, lines: 2 };

  test('a recalled cut result comes back whole — the data, no tag, no cut note', () => {
    const recalled = recallResult(item, {});
    if (!recalled.ok) throw new Error(recalled.error);
    expect(recalled.text).toBe(`[recalled ${item.id} — ${item.lines} lines]\n${data}`);
  });

  test('applyRecall stubs a cut result through the real path — `apiHistory(h)` (no raw) then applyRecall', () => {
    const out = applyRecall(apiHistory(h), items, new Set([items[0]!.id]), ai);
    expect(out[1]!.content).toBe(items[0]!.stub);
  });

  test('a stale stubbed id (a session saved under the old id source) is ignored, not an error', () => {
    expect(applyRecall(h, items, new Set(['res:deadbeef']), ai)).toEqual(h);
  });

  test('a shell item id stays its content hash — an old out: id remains recallable', () => {
    const [sh] = bulkyItems([{ role: 'shell', content: out, shell: meta }], 10, resultData);
    expect(sh!.id).toBe(`out:${hashOf(out).slice(0, 8)}`);
  });
});

// ─── The recall tool's own result ─────────────────────────────────────────────
// The tool's result is the recalled item's data, so the def declares the ceiling
// and a recalled item is never re-cut at the conversation's cap; over the ceiling
// the cut's note says pipe, and the result's own stub points back at the item.

test('the recall def declares the ceiling — a recalled item is never re-cut at the default cap', () => {
  const def = coreTools({}).tools.find((t) => t.function.name === 'recall')!;
  expect(def.maxResultChars).toBe(TOOL_RESULT_MAX_CHARS_CEILING);
  expect(resolveToolResultCap(TOOL_RESULT_MAX_CHARS_DEFAULT, def.maxResultChars)).toBe(200_000);
});

test('the exec reads live and kept items alike', async () => {
  const data = 'kept data\n'.padEnd(100, 'x');
  const item: BulkyItem = { id: itemId('res', hashOf(data)), hash: hashOf(data), kind: 'res', stub: '[r]', chars: data.length, lines: 1, content: data };
  const core = coreTools({});
  // The kept record alone answers an id the history no longer holds.
  const kept = await core.exec('recall', { id: item.id }, { recall: { items: () => [], kept: () => [item] } } as never);
  expect(kept).toBe(`[recalled ${item.id} — 1 lines]\n${data}`);
  // A live item wins over its kept twin when both carry the id.
  const twin: BulkyItem = { ...item, content: 'a stale copy' };
  const both = await core.exec('recall', { id: item.id }, { recall: { items: () => [item], kept: () => [twin] } } as never);
  expect(both).toBe(`[recalled ${item.id} — 1 lines]\n${data}`);
});

test('a recall result over the ceiling is cut with the pipe note, and its stub names the recalled item', () => {
  const call = (cid: string, name: string): ChatMessage =>
    ({ role: 'assistant', content: null, tool_calls: [{ id: cid, type: 'function', function: { name, arguments: '{"id":"x"}' } }] });
  const data = 'y'.repeat(250_000);
  const hash = hashOf(data);
  const id = itemId('res', hash);
  const item: BulkyItem = { id, hash, kind: 'res', stub: '', chars: data.length, lines: 1, content: data, callId: 'c1' };
  const recalled = recallResult(item, {});
  if (!recalled.ok) throw new Error(recalled.error);
  const returned = recalled.text; // `[recalled res:… — 1 lines]\n` + the data
  const cut = capToolResult(`OK: ${returned}`, TOOL_RESULT_MAX_CHARS_CEILING, cutRouteFor('recall', returned));
  expect(cut).toContain('the whole text is kept: pipe this call\'s data');
  expect(cut).not.toContain('recall(');
  const [itsItem] = bulkyItems([call('c2', 'recall'), { role: 'tool', tool_call_id: 'c2', content: cut, raw: returned }], 4096, resultData);
  expect(itsItem!.stub).toContain(`recall("${id}")`); // back at the recalled item
});

test('a kept item over the ceiling is cut with the pipe note exactly as a live one', async () => {
  const call = (cid: string, name: string): ChatMessage =>
    ({ role: 'assistant', content: null, tool_calls: [{ id: cid, type: 'function', function: { name, arguments: '{"id":"x"}' } }] });
  const data = 'y'.repeat(250_000);
  const [item] = keptResultItems([{ t: 'call', id: 'c1', name: 'read_file', args: { path: 'a.ts' }, outcome: 'ok', result: data }], null, 4096);
  // The exec's kept path answers the id the same as a live item does.
  const core = coreTools({});
  const returned = await core.exec('recall', { id: item!.id }, { recall: { items: () => [], kept: () => [item!] } } as never) as string;
  expect(returned).toContain(data);
  const cut = capToolResult(`OK: ${returned}`, TOOL_RESULT_MAX_CHARS_CEILING, cutRouteFor('recall', returned));
  expect(cut).toContain('the whole text is kept: pipe this call\'s data');
  expect(cut).not.toContain('recall(');
  const [itsItem] = bulkyItems([call('c2', 'recall'), { role: 'tool', tool_call_id: 'c2', content: cut, raw: returned }], 4096, resultData);
  expect(itsItem!.stub).toContain(`recall("${item!.id}")`); // back at the recalled item
});
