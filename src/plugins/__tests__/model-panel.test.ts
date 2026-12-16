// The bare `/model` panel's rows (`modelPanelRows`): the reset first, then per provider
// — the marked-default one first, the rest in key order — a dim group header followed by
// that provider's models as `modelRows` types them for the scope (the scope's own as
// bare ids, the others as refs). The mark is the choice the session names. Pure: the
// same fixtures `model-roles.test.ts` speaks.
import { describe, expect, test } from 'bun:test';
import { modelPanelRows } from '../../assistant/model-roles';

// The canonical fixture: RWB is the marked-default provider (named 'RWB LLM'), carrying
// the first model (Coder), a `fast` holder and a bare id; RWB2 (named 'RWB Two') holds a
// `deep`, its OWN `fast` and a bare id.
const PROVIDERS = {
  providers: {
    RWB: {
      default: true, name: 'RWB LLM',
      models: {
        coder: { role: 'default', name: 'Coder', contextWindow: 512_000 },
        mini: { role: 'fast' },
        cheap: {},
      },
    },
    RWB2: {
      name: 'RWB Two',
      models: {
        big: { role: 'deep', contextWindow: 1_048_576 },
        fast2: { role: 'fast' },
        wide: {},
      },
    },
  },
};

describe('modelPanelRows', () => {
  test('the reset row first, marked while the session names no model of its own', () => {
    expect(modelPanelRows(PROVIDERS, 'RWB', undefined)[0]).toEqual({
      id: 'default', text: 'default (Coder · RWB LLM)', detail: '512k', tone: 'ok',
    });
  });
  test('the reset row is unmarked while the session names a model of its own', () => {
    expect(modelPanelRows(PROVIDERS, 'RWB', 'mini')[0]?.tone).toBeUndefined();
  });
  test('the marked-default provider\'s group first, then the others in key order — the scope names the rows, not the groups', () => {
    // Scoped to RWB2, its rows are the bare ids and RWB's are refs; the GROUPS still
    // run marked-default first.
    expect(modelPanelRows(PROVIDERS, 'RWB2', undefined).map((r) => r.id)).toEqual([
      'default',
      'group:RWB', 'RWB/coder', 'RWB/mini', 'RWB/cheap',
      'group:RWB2', 'big', 'fast2', 'wide',
    ]);
    expect(modelPanelRows(PROVIDERS, 'RWB', undefined).map((r) => r.id)).toEqual([
      'default',
      'group:RWB', 'coder', 'mini', 'cheap',
      'group:RWB2', 'RWB2/big', 'RWB2/fast2', 'RWB2/wide',
    ]);
  });
  test('the marked-default provider leads even when key order lists it last', () => {
    // The order above cannot tell marked-default-first from plain key order: RWB is
    // both. Here the marked one is LAST in the map, and its group still leads — the
    // panel's one deliberate departure from key order.
    const ai = {
      providers: {
        Zed: { name: 'Zed', models: { z1: { role: 'deep' } } },
        Default: { default: true, name: 'The Default', models: { d1: { role: 'default' } } },
      },
    };
    // Scoped to Zed: its rows are the bare ids, the marked provider's are refs — and
    // its group still comes first.
    expect(modelPanelRows(ai, 'Zed', undefined).map((r) => r.id)).toEqual([
      'default',
      'group:Default', 'Default/d1',
      'group:Zed', 'z1',
    ]);
    expect(modelPanelRows(ai, 'Zed', undefined).find((r) => r.id === 'group:Default')).toEqual({ id: 'group:Default', text: 'The Default · default', kind: 'group' });
  });
  test('a group header is a group row: the provider\'s name, the mark said, nothing else on it', () => {
    const rows = modelPanelRows(PROVIDERS, 'RWB', undefined);
    expect(rows.find((r) => r.id === 'group:RWB')).toEqual({ id: 'group:RWB', text: 'RWB LLM · default', kind: 'group' });
    expect(rows.find((r) => r.id === 'group:RWB2')).toEqual({ id: 'group:RWB2', text: 'RWB Two', kind: 'group' });
  });
  test('a model row is the typeable word, the model\'s name and role, its window', () => {
    const rows = modelPanelRows(PROVIDERS, 'RWB', undefined);
    expect(rows.find((r) => r.id === 'coder')).toEqual({ id: 'coder', text: 'Coder · default', detail: '512k' });
    expect(rows.find((r) => r.id === 'mini')).toEqual({ id: 'mini', text: 'mini · fast', detail: '200k' });
    expect(rows.find((r) => r.id === 'cheap')).toEqual({ id: 'cheap', text: 'cheap', detail: '200k' });
    expect(rows.find((r) => r.id === 'RWB2/big')).toEqual({ id: 'RWB2/big', text: 'big · deep', detail: '1049k' });
  });
  test('the mark is the choice the session names: the row whose model it is, ok-toned', () => {
    const rows = modelPanelRows(PROVIDERS, 'RWB', 'RWB2/big');
    expect(rows.find((r) => r.id === 'RWB2/big')?.tone).toBe('ok');
    expect(rows.find((r) => r.id === 'coder')?.tone).toBeUndefined();
    expect(rows.find((r) => r.id === 'mini')?.tone).toBeUndefined();
    // The bare word names the scope's row the same way.
    const scoped = modelPanelRows(PROVIDERS, 'RWB2', 'RWB2/big');
    expect(scoped.find((r) => r.id === 'big')?.tone).toBe('ok');
    expect(scoped.find((r) => r.id === 'RWB/coder')?.tone).toBeUndefined();
  });
  test('a provider with an empty catalogue still shows its header', () => {
    const ai = {
      providers: {
        RWB: { default: true, name: 'RWB LLM', models: { coder: { role: 'default' } } },
        EMPTY: { name: 'Nothing', models: {} },
        BARE: { name: 'Bare' },
      },
    };
    expect(modelPanelRows(ai, 'RWB', undefined).map((r) => r.id)).toEqual([
      'default', 'group:RWB', 'coder', 'group:EMPTY', 'group:BARE',
    ]);
    expect(modelPanelRows(ai, 'RWB', undefined).find((r) => r.id === 'group:EMPTY')).toEqual({ id: 'group:EMPTY', text: 'Nothing', kind: 'group' });
    expect(modelPanelRows(ai, 'RWB', undefined).find((r) => r.id === 'group:BARE')).toEqual({ id: 'group:BARE', text: 'Bare', kind: 'group' });
  });
  test('with no providers there is the reset alone', () => {
    expect(modelPanelRows({}, undefined, undefined)).toEqual([
      { id: 'default', text: 'default', detail: '200k', tone: 'ok' },
    ]);
  });
});
