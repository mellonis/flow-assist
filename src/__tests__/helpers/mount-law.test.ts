// A fixture that mounts the app itself (`renderApp` outside `bootApp`) hands the mount
// to `trackApp` — or the mount outlives its test: a throw before the fixture's own
// `unmount` line leaks a whole React app into every later test of the shared process,
// which is the fastest known way to drift another file's frame comparisons. This is the
// law with teeth (helpers/scripted.ts's `bootApp` is the contract's own home and mounts
// through the same `trackApp`-tracked handle).
//
// The rule here is line-shaped and says so: every line that calls `renderApp(` in a test
// file must wrap it in `trackApp(` on that same line. A mount on more than one line is
// still caught — its `renderApp(` line would not say `trackApp(`.
import { expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

const helpers = import.meta.dir;
const src = path.resolve(helpers, '../..');
const root = path.resolve(src, '..');

const TREES = ['src', 'scripts', 'packages'].map((d) => path.join(root, d));

function filesUnder(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') filesUnder(full, out);
    } else if (entry.name.endsWith('.test.ts') || entry.name.endsWith('.test.tsx')) out.push(full);
  }
  return out;
}

test('every direct renderApp mount in a test file passes through trackApp', () => {
  const self = path.join(helpers, 'mount-law.test.ts');
  const offenders: string[] = [];
  for (const dir of TREES) for (const f of filesUnder(dir)) {
    // This file names the rule, so it spells the call TWICE (its doc line and the
    // law's own test title) — the skip is the whole file, both lines with it.
    if (f === self) continue;
    const lines = fs.readFileSync(f, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (!line.includes('renderApp(')) return;
      if (line.includes('trackApp(')) return;
      offenders.push(`${path.relative(root, f)}:${i + 1} — a direct mount must go through trackApp (helpers/scripted.ts), or the app outlives its test`);
    });
  }
  expect(offenders).toEqual([]);
});
