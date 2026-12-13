// What `bun publish` ships is what an author installs: the build with its `.d.ts`, the
// sources the `bun` condition points at, never the tests.
import { expect, test } from 'bun:test';
import path from 'node:path';
import pkg from '../../package.json';
import tsconfig from '../../tsconfig.json';
import pluginUiPkg from '../../../plugin-ui/package.json';

const dir = path.resolve(import.meta.dir, '../..');

test('the package ships its build and the sources its bun condition names, without the tests', () => {
  expect(pkg.files).toEqual(expect.arrayContaining(['dist', 'src', '!src/**/__tests__']));
  expect(pkg.exports['.'].bun.startsWith('./src/')).toBe(true);
  expect(pkg.main.startsWith('./dist/')).toBe(true);
  expect(pkg.scripts.prepublishOnly).toBe('tsc -p tsconfig.json');
  expect(tsconfig.exclude).toContain('src/**/__tests__');
});

test('the package pins the vocabulary package by its published version', () => {
  // The relationship, not a literal: the pin follows
  // `packages/plugin-ui/package.json` wherever its version goes, so `remote`
  // publishes only against the vocabulary it names.
  expect(pkg.dependencies).toEqual({ '@flow-assist/plugin-ui': pluginUiPkg.version });
});

test('the package builds on its own: tsc finds the bun types', () => {
  const tsc = path.resolve(dir, '../../node_modules/.bin/tsc');
  // The vocabulary's `dist/` is gitignored and this tsconfig resolves
  // `@flow-assist/plugin-ui` by its published shape (`dist/index.d.ts`): the
  // build runs first, so `remote` is validated against a fresh build of what
  // the pin names.
  const pluginUi = path.resolve(dir, '../plugin-ui');
  const build = Bun.spawnSync([tsc, '-p', 'tsconfig.json'], { cwd: pluginUi, env: { ...process.env } });
  expect(build.stdout.toString() + build.stderr.toString()).toBe('');
  expect(build.exitCode).toBe(0);
  const r = Bun.spawnSync([tsc, '-p', 'tsconfig.json', '--noEmit'], { cwd: dir, env: { ...process.env } });
  expect(r.stdout.toString() + r.stderr.toString()).toBe('');
  expect(r.exitCode).toBe(0);
});
