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
// the panel; the ruling of 2026-12-14). The hook mirrors the screens' `open(api, params)`,
// and its return is the twin's VERDICT of what took the open: `true` — the screen went up,
// or what was opened in the twin's own words (the screens' `open` returns the same).
// `false` is SILENCE, the same as a `void` return — no verdict — and a DECLINE is a
// THROWN error's words, never `false`. The loader's `screenOpened` answer to the model is
// built from the verdict — what the panel actually did, instead of a silence the model
// would have to guess at.
const full: WebPlugin = {
  ...plugin,
  onKey: () => {},
  openScreen: (name: string, params: unknown): boolean | string | void => {
    void name;
    void params;
    return 'board FRONT';
  },
  dispose: () => {},
};

// A twin of the first hook shape: a `void` return gives the loader NO verdict, and the
// loader claims nothing on the twin's behalf. Staying legal IS the contract — nothing a
// twin built before the verdict breaks.
const quiet: WebPlugin = { ...plugin, openScreen: () => {} };

// The verdict's shape is the growth, and it is a compile pin: a hook's answer the loader
// can read (`true`, the twin's words — or silence, `false` and nothing alike, which is
// legal and means "no verdict").
type HookReturn = ReturnType<NonNullable<WebPlugin['openScreen']>>;
const readable: boolean extends HookReturn ? true : false = true;
const nothingIsLegal: void extends HookReturn ? true : false = true;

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
  // The verdict rides the hook's return: what was opened, in the twin's own words…
  expect(full.openScreen?.('show', { canvas: 'ci' })).toBe('board FRONT');
  // …and a twin that says nothing gives the loader no verdict to carry.
  expect(quiet.openScreen?.('show', {})).toBeUndefined();
  expect(readable).toBe(true);
  expect(nothingIsLegal).toBe(true);
  full.dispose?.();
  expect(await api.call('plugin.verb', { id: 1 })).toBeUndefined();
  expect(api.redraw()).toBeUndefined();
});
