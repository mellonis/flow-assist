import { describe, expect, test } from 'bun:test';
import type { ImageRef } from '../images';
import { outputCapNote } from '../journal';
import { hashOf, imageStub, itemId } from '../recall';
import { keptImageItems, keptOutputItems, keptResultItems } from '../recall-kept';
import { SKILL_TOOL } from '../skill-file';

describe('keptResultItems', () => {
  test('a call row becomes a res item per kept field — the id hashes the data', () => {
    const data = 'x'.repeat(5000);
    const rows = [{ t: 'call', id: 'c1', name: 'read_file', args: { path: 'a.ts' }, outcome: 'ok', result: data }];
    const items = keptResultItems(rows, null, 4096);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: itemId('res', hashOf(data)), hash: hashOf(data), kind: 'res', content: data, chars: 5000, lines: 1, callId: 'c1' });
    expect(items[0]!.stub).toBe(`[read_file a.ts — 1 lines — recall("${items[0]!.id}")]`);
  });

  test('a framed row offers raw and result both; a replaced field is never recalled', () => {
    const raw = 'd'.repeat(5000), framed = 't'.repeat(5000);
    const both = keptResultItems([{ t: 'call', id: 'c', name: 'w', args: {}, result: framed, raw }], null, 4096);
    expect(both.map((i) => i.id).sort()).toEqual([itemId('res', hashOf(framed)), itemId('res', hashOf(raw))].sort());
    expect(keptResultItems([{ t: 'call', id: 'c', name: 'w', args: {}, result: framed, raw: '[not kept: 9000 — over the journal\'s 4 MB line bound]', omitted: { raw: 9000 } }], null, 4096)
      .map((i) => i.id)).toEqual([itemId('res', hashOf(framed))]);
    // `raw: null` — the tool said it has no data of its own — leaves the sent text as the
    // data `resultData` reads, so a bulky "no data" result keeps its id.
    expect(keptResultItems([{ t: 'call', id: 'c', name: 'w', args: {}, result: framed, raw: null }], null, 4096)
      .map((i) => i.id)).toEqual([itemId('res', hashOf(framed))]);
  });

  test('a row whose result the journal replaced keeps only what is left', () => {
    const raw = 'd'.repeat(5000), note = '[not kept: 9000 — over the journal\'s 4 MB line bound]';
    expect(keptResultItems([{ t: 'call', id: 'c', name: 'w', args: {}, raw, result: note, omitted: { result: 9000 } }], null, 4096)
      .map((i) => i.id)).toEqual([itemId('res', hashOf(raw))]);
    expect(keptResultItems([{ t: 'call', id: 'c', name: 'w', args: {}, result: note, omitted: { result: 9000 } }], null, 4096)).toEqual([]);
  });

  test('rows of another conversation are not ours', () => {
    const data = 'y'.repeat(5000);
    const rows = [{ t: 'call', id: 'c', name: 'w', args: {}, result: data, task: 'worker' }];
    expect(keptResultItems(rows, null, 4096)).toEqual([]);
    expect(keptResultItems(rows, { task: 'worker' }, 4096)).toHaveLength(1);
  });

  test('a subagent takes its own tagged rows alone', () => {
    const data = 'y'.repeat(5000);
    const rows = [{ t: 'call', id: 'c', name: 'w', args: {}, result: data, subagent: 'helper' }];
    expect(keptResultItems(rows, { task: 'worker' }, 4096)).toEqual([]);
    expect(keptResultItems(rows, { subagent: 'helper' }, 4096)).toHaveLength(1);
  });

  test('a skill result is never an item; a small one is not bulky', () => {
    const rows = [{ t: 'call', id: 'c', name: SKILL_TOOL, args: {}, result: 'y'.repeat(5000) },
                  { t: 'call', id: 'c2', name: 'w', args: {}, result: 'small' }];
    expect(keptResultItems(rows, null, 4096)).toEqual([]);
  });

  test('the same data in two rows is one item, named by the first call', () => {
    const data = 'z'.repeat(5000);
    const rows = [{ t: 'call', id: 'c1', name: 'w', args: {}, result: data }, { t: 'call', id: 'c2', name: 'w', args: {}, result: data }];
    const items = keptResultItems(rows, null, 4096);
    expect(items).toHaveLength(1);
    expect(items[0]!.callId).toBe('c1');
  });

  test('a malformed omitted mark is no mark — rows are disk input, and nothing throws', () => {
    const data = 'd'.repeat(5000);
    expect(keptResultItems([{ t: 'call', id: 'c', name: 'w', args: {}, result: data, omitted: 'oops' }], null, 4096)
      .map((i) => i.content)).toEqual([data]);
    expect(keptResultItems([{ t: 'call', id: 'c', name: 'w', args: {}, result: data, raw: 'r'.repeat(5000), omitted: 42 }], null, 4096)
      .map((i) => i.content).sort()).toEqual([data, 'r'.repeat(5000)].sort());
  });
});

describe('keptOutputItems', () => {
  test('a shell run becomes an out item from its recorded id and stitched output, ending with its status line', () => {
    const rows = [
      { t: 'shell', command: 'seq 1 3', cwd: '~/w' },
      { t: 'shell-out', text: '1\n2\n3\n' },
      { t: 'shell-end', command: 'seq 1 3', status: 'exit 0', ms: 42, outId: 'out:12345678' },
    ];
    const [item] = keptOutputItems(rows, null);
    expect(item).toMatchObject({ id: 'out:12345678', kind: 'out', content: '1\n2\n3\n(exit 0)' });
    expect(item!.stub.startsWith('[! seq 1 3 — exit 0')).toBe(true); // shellStub(id, meta, '')
    expect(item!.stub).toContain('3 lines'); // the meta counts the output it printed
    expect(item!.stub).toContain('recall("out:12345678")');
  });

  test('a failed run reads as failed — the content carries its own status line', () => {
    const rows = [
      { t: 'shell', command: 'make', cwd: '~/w' },
      { t: 'shell-out', text: 'boom\n' },
      { t: 'shell-end', command: 'make', status: 'exit 2', ms: 42, outId: 'out:12345678' },
    ];
    const [item] = keptOutputItems(rows, null);
    expect(item!.content).toBe('boom\n(exit 2)');
    expect(item!.content!.endsWith('(exit 2)')).toBe(true);
  });

  test('a capped recording says what is kept of how much, the way /export says it', () => {
    const rows = [
      { t: 'shell', command: 'big', cwd: '~/w' },
      { t: 'shell-out', text: 'head\n' },
      { t: 'shell-out', capped: true, total: 9_000_000 },
      { t: 'shell-end', command: 'big', status: 'exit 0', ms: 42, outId: 'out:12345678' },
    ];
    const [item] = keptOutputItems(rows, null);
    expect(item!.content).toBe([
      'head',
      'the journal keeps the first 8.0 MB of this output — 9000000 bytes in all',
      '(exit 0)',
    ].join('\n'));
    // A marker row without a number to its total names no amount: no claim is made.
    const starved = keptOutputItems([
      { t: 'shell', command: 'big', cwd: '~/w' },
      { t: 'shell-out', text: 'head\n' },
      { t: 'shell-out', capped: true },
      { t: 'shell-end', command: 'big', status: 'exit 0', ms: 42, outId: 'out:12345678' },
    ], null);
    expect(starved[0]!.content).toBe('head\n(exit 0)');
  });

  test('an imported shell row keeps its exact bytes under the same id', () => {
    const output = 'The person ran a shell command in /w:\n\n! ls\n(exit 0 · 1s)\n```\n1\n```';
    const [item] = keptOutputItems([{ t: 'shell', command: 'ls', output }], null);
    expect(item).toMatchObject({ id: itemId('out', hashOf(output)), content: output });
  });

  test('a foreign row inside a run contributes nothing; a run with no outId is skipped', () => {
    const rows = [
      { t: 'shell', command: 'a' }, { t: 'shell-out', text: 'x\n' },
      { t: 'shell-out', text: 'NOT OURS\n', task: 'worker' },
      { t: 'shell-end', command: 'a', status: 'exit 0', ms: 1, outId: 'out:12345678' },
      { t: 'shell', command: 'b' }, { t: 'shell-end', command: 'b', status: 'exit 0', ms: 1 },
    ];
    const items = keptOutputItems(rows, null);
    expect(items).toHaveLength(1);
    expect(items[0]!.content).toBe('x\n(exit 0)');
  });

  test('an outId in no shape a recorded id takes names no item — never one for findItem to echo', () => {
    const rows = [
      { t: 'shell', command: 'a' }, { t: 'shell-out', text: 'x\n' },
      { t: 'shell-end', command: 'a', status: 'exit 0', ms: 1, outId: 'out: NOT AN ID\n[[[]]]' },
      { t: 'shell', command: 'b' }, { t: 'shell-out', text: 'y\n' },
      { t: 'shell-end', command: 'b', status: 'exit 0', ms: 1, outId: 'res:12345678' },
      { t: 'shell', command: 'c' }, { t: 'shell-out', text: 'z\n' },
      { t: 'shell-end', command: 'c', status: 'exit 0', ms: 1, outId: 42 },
    ];
    expect(keptOutputItems(rows, null)).toEqual([]);
  });
});

describe('keptImageItems', () => {
  const ref = (sha: string, name = 'shot.png'): ImageRef =>
    ({ n: 0, name, path: `/tmp/${name}`, sha256: sha, mime: 'image/png', bytes: 12 });

  test('a ref becomes an img item keyed by its sha, with the stub imageStub makes', () => {
    const refA = ref('a'.repeat(64));
    const [item] = keptImageItems([refA]);
    expect(item).toEqual({ id: itemId('img', refA.sha256), hash: refA.sha256, kind: 'img', stub: imageStub(refA), chars: 0, lines: 0, ref: refA });
    expect(item!.id).toBe(`img:${'a'.repeat(8)}`);
  });

  test('the same image from two sources is one item, named by the first ref', () => {
    const sha = 'b'.repeat(64);
    const first = ref(sha, 'a.png'), second = ref(sha, 'b.png');
    const items = keptImageItems([first, first, second]);
    expect(items).toHaveLength(1);
    expect(items[0]!.ref).toBe(first);
    expect(keptImageItems([])).toEqual([]);
  });
});

// The seam resolves an item's bytes on demand: the cache keeps the index (id, stub,
// counts), never the journal's byte-strings.
describe('kept content resolution', () => {
  test('a kept item holds none of its bytes — the seam resolves them per access', () => {
    const data = 'x'.repeat(5000);
    const rows = [{ t: 'call', id: 'c1', name: 'w', args: {}, result: data }];
    const seen: unknown[] = [];
    const items = keptResultItems(rows, null, 4096, (loc) => { seen.push(loc); return 'resolved'; });
    expect(seen).toEqual([]); // the build keeps the index only
    expect(items[0]!.content).toBe('resolved');
    expect(seen).toEqual([{ row: 0, field: 'result' }]);
    expect(items[0]!.content).toBe('resolved'); // resolved again per access — never stored
    expect(seen).toHaveLength(2);
  });

  test('a kept run resolves its bytes through the seam and keeps its notes beside', () => {
    const rows = [
      { t: 'shell', command: 'seq 1 3' },
      { t: 'shell-out', text: '1\n2\n3\n' },
      { t: 'shell-out', capped: true, total: 9000 },
      { t: 'shell-end', command: 'seq 1 3', status: 'exit 0', ms: 42, outId: 'out:12345678' },
    ];
    const seen: unknown[] = [];
    const [item] = keptOutputItems(rows, null, (loc) => { seen.push(loc); return '1\n2\n3\n'; });
    expect(seen).toEqual([]); // the build keeps the index only
    expect(item!.content).toBe(['1\n2\n3', outputCapNote(9000), '(exit 0)'].join('\n'));
    expect(seen).toEqual([{ from: 1, to: 2 }]); // the chunk rows' range — one whole-file read at the seam
  });

  test('without a seam the item keeps its bytes — callers that hold the rows already', () => {
    const data = 'y'.repeat(5000);
    const [item] = keptResultItems([{ t: 'call', id: 'c', name: 'w', args: {}, result: data }], null, 4096);
    expect(item!.content).toBe(data);
  });
});
