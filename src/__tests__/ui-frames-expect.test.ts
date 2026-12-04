// The script's interface is its exit code: `--expect` is the one-command gate
// (`bun run ui:check`), so this runs it as a person would. It asserts the run — its
// verdict and its totals — and never a scenario's own expectations: those are the
// regression set's business, and filling them in must not break this.
import { expect, test } from 'bun:test';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dir, '../..');

const run = async (...args: string[]) => {
  const child = Bun.spawn({ cmd: [process.execPath, 'scripts/ui-frames.ts', ...args], cwd: repoRoot, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code: await child.exited, stdout, stderr };
};

test('--expect runs the scenario and ends with the run totals', async () => {
  const { code, stdout } = await run('--expect', 'input');
  expect(code).toBe(0);
  expect(stdout).toMatch(/scenarios: 1 · checkpoints: \d+ · checks: \d+ · missed: 0/);
}, 60_000);

test('--expect refuses an explicit --size', async () => {
  const { code, stderr } = await run('--expect', '--size', '80x24', 'input');
  expect(code).toBe(2);
  expect(stderr).toContain('--expect checks the canonical size — drop --size');
}, 60_000);

test('--expect exits 2 for an unknown scenario', async () => {
  const { code } = await run('--expect', 'nope');
  expect(code).toBe(2);
}, 60_000);
