// The twin contract: one typed fixture per interface — an assignment that compiles is
// the pin for a shape — and the one runtime pin beside them: the contract is types only,
// so the module holds no values.
import { expect, test } from 'bun:test';
import type { BuildWebPlugin, EntryChip, Frame, WebPlugin, WebPluginApi } from '../index';

const entry: EntryChip[] = [{ action: 'refresh' }, { action: 'board', key: 'b' }];

const plugin: WebPlugin = {
  frame: (): Frame => ({
    surface: ['Box', {}, ['Badge', { label: 'ready', tone: 'info' }]],
    keycaps: [{ action: 'refresh', label: 'Refresh' }],
  }),
  entry,
  onAction: () => {},
  onField: () => {},
};

const api: WebPluginApi = {
  call: <T = unknown>(verb: string, args?: unknown): Promise<T> => {
    void verb;
    void args;
    return Promise.resolve(undefined as T);
  },
  redraw: () => {},
};

const build: BuildWebPlugin = (a: WebPluginApi): WebPlugin => {
  void a;
  return plugin;
};

// The optional members, filled — `openScreen` among them (a model-opened screen reaching
// the panel; the ruling of 2026-12-14). The hook mirrors the screens' `open(api, params)`.
const full: WebPlugin = {
  ...plugin,
  onKey: () => {},
  openScreen: (name: string, params: unknown) => {
    void name;
    void params;
  },
  dispose: () => {},
};

test('the contract is types only: the module exists and holds no values', async () => {
  const mod = await import('../web-plugin');
  expect(Object.keys(mod).sort()).toEqual([]);
});

test('a built twin answers its frame and takes what the person did', async () => {
  const built = await build(api);
  expect(built.frame().keycaps).toEqual([{ action: 'refresh', label: 'Refresh' }]);
  expect(built.entry).toEqual([{ action: 'refresh' }, { action: 'board', key: 'b' }]);
  await built.onAction('board');
  await built.onField({ id: 'search', value: 'fl' });
  await full.onKey?.({ name: 'r', id: 'ctrl+r', ctrl: true, action: 'refresh' });
  full.openScreen?.('show', { canvas: 'ci' });
  full.dispose?.();
  expect(await api.call('plugin.verb', { id: 1 })).toBeUndefined();
  expect(api.redraw()).toBeUndefined();
});
