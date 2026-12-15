// The twin's size seam: `WebPluginApi.size` — the panel's region in CELLS — is
// ADDITIVE and optional (the drag seam's contract genre): a twin built for the previous
// number (`WebPluginApi` was `call` + `redraw`) compiles whole and reads nothing new,
// so the vocabulary's number does not move (`./versions.ts`'s own law — the
// `362494e` precedent twice over).
import { expect, test } from 'bun:test';
import type { WebPluginApi } from '../index';
import { PLUGIN_UI_V } from '../index';

test('the vocabulary number is still 1 — the size grows within it', () => {
  expect(PLUGIN_UI_V).toBe(1);
});

test('the api may carry its region — and one built for the previous number compiles whole', () => {
  const plain: WebPluginApi = {
    call: <T = unknown>(verb: string, args?: unknown): Promise<T> => {
      void verb;
      void args;
      return Promise.resolve(undefined as T);
    },
    redraw: () => {},
  };
  expect(plain.size).toBeUndefined();
  const sized: WebPluginApi = { ...plain, size: { width: 96, height: 38 } };
  // The region's CELLS — the twin's own measure words ("in TERMINAL COLUMNS"), what
  // the eas twin duck-reads as `api.size?.width`.
  expect(sized.size?.width).toBe(96);
  expect(sized.size?.height).toBe(38);
});
