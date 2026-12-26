import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostStateDir } from '../../../config/load';
import { createCacheService } from '../cache';

test('cache namespaces do not collide', () => {
  const c = createCacheService({ cache: { enabled: true } });
  c.set('tracker', 'issues', [1], 0);
  c.set('gitlab', 'issues', [2], 0);
  expect(c.get('tracker', 'issues')).toEqual([1]);
  expect(c.get('gitlab', 'issues')).toEqual([2]);
});

test('two services over one file do not undo each other’s writes', () => {
  // Two processes of the host (the daemon that runs the chat and the terminal UI it
  // serves) each build their own cache service over the same file.
  const dir = mkdtempSync(join(tmpdir(), 'flow-assist-cache-'));
  const file = join(dir, 'cache.json');
  const app = createCacheService({}, file);
  const daemon = createCacheService({}, file);
  daemon.set('canvas/templates', 'project:/w/recipe', { ok: true }, 0);
  app.set('gitlab/issues', 'k', [1], 60_000);
  // Both entries stand: the app's write did not put back a store loaded before the
  // daemon's save.
  expect(createCacheService({}, file).get('canvas/templates', 'project:/w/recipe')).toEqual({ ok: true });
  expect(createCacheService({}, file).get('gitlab/issues', 'k')).toEqual([1]);
  // A flush of one namespace leaves the rest alone.
  createCacheService({}, file).clear('gitlab/issues');
  expect(createCacheService({}, file).get('canvas/templates', 'project:/w/recipe')).toEqual({ ok: true });
  expect(createCacheService({}, file).get('gitlab/issues', 'k')).toBeUndefined();
  rmSync(dir, { recursive: true, force: true });
});

test('under bun test the cache writes no file at all', () => {
  // These two lines would otherwise land in the person's own `cache.json`, and the
  // `x` that flushes the cache would empty it. `createCacheService` takes no path and there is no
  // `cache.file` setting, so a test has nothing of its own to name: under a test run
  // the store stays in memory and answers just the same.
  const c = createCacheService({ cache: { enabled: true } });
  c.set('tracker', 'issues', [1], 0);
  c.clear();
  expect(existsSync(join(hostStateDir(), 'cache.json'))).toBe(false);
});