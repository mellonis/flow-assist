// The vocabulary package ships with the host under the host's version — and its number
// is its own, not the host API's.
import { expect, test } from 'bun:test';
import { PLUGIN_UI_V } from '@flow-assist/plugin-ui';
import { hostVersion } from '../version';
import pkg from '../../packages/plugin-ui/package.json';

test('the vocabulary number is its own', () => {
  expect(PLUGIN_UI_V).toBe(1);
});

test('@flow-assist/plugin-ui carries the host version', () => {
  expect(pkg.version).toBe(hostVersion());
  expect(pkg.name).toBe('@flow-assist/plugin-ui');
});
