import { describe, expect, test } from 'bun:test';
import { hashOf, itemId } from '../recall';
import { keptResultItems } from '../recall-kept';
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
});
