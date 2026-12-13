// What `bun publish` ships is what an author installs: the build with its `.d.ts`, the
// sources the `bun` condition points at, never the tests. The package imports nothing,
// so the same words run anywhere a frame is drawn.
import { expect, test } from 'bun:test';
import path from 'node:path';
import pkgJson from '../../package.json';
import tsconfig from '../../tsconfig.json';

// A package with no dependencies omits the field, so the manifest is read with it
// optional.
const pkg = pkgJson as typeof pkgJson & { dependencies?: Record<string, string> };

const dir = path.resolve(import.meta.dir, '../..');

test('the package ships its build and the sources its bun condition names, without the tests', () => {
  expect(pkg.exports['.']).toEqual({ bun: './src/index.ts', types: './dist/index.d.ts', default: './dist/index.js' });
  expect(pkg.files).toEqual(['dist', 'src', '!src/**/__tests__', 'README.md']);
  expect(pkg.main).toBe('./dist/index.js');
  expect(pkg.types).toBe('./dist/index.d.ts');
  expect(pkg.scripts.prepublishOnly).toBe('tsc -p tsconfig.json');
  expect(tsconfig.exclude).toContain('src/**/__tests__');
});

test('the package imports nothing', () => {
  expect(Object.keys(pkg.dependencies ?? {})).toEqual([]);
});

test('the package builds on its own: tsc finds the bun types', () => {
  const tsc = path.resolve(dir, '../../node_modules/.bin/tsc');
  const r = Bun.spawnSync([tsc, '-p', 'tsconfig.json', '--noEmit'], { cwd: dir, env: { ...process.env } });
  expect(r.stdout.toString() + r.stderr.toString()).toBe('');
  expect(r.exitCode).toBe(0);
});
