import { describe, it, expect } from 'bun:test';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '../..');

describe('repo docs', () => {
  it('AGENTS.md exists and sets the English-language rule', () => {
    expect(existsSync(join(root, 'AGENTS.md'))).toBe(true);
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toMatch(/English/);
  });
  it('CLAUDE.md points at AGENTS.md', () => {
    expect(readFileSync(join(root, 'CLAUDE.md'), 'utf8')).toMatch(/AGENTS\.md/);
  });
  it('README.md is present', () => {
    expect(existsSync(join(root, 'README.md'))).toBe(true);
  });
  // The Testing picture and the gate's ledger say the same known-red line: the
  // gate's verdict prints what `scripts/test-gate.ts` holds, and AGENTS.md names
  // the same red in the same words (`src/__tests__/docs.test.ts` holds the pair).
  it('AGENTS.md and the gate ledger name the known red in the same words', () => {
    const head = 'a no-op click on a plugin panel still costs one';
    const tail = '(the press-log redraw vs read-at-every-draw)';
    const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    const gate = readFileSync(join(root, 'scripts/test-gate.ts'), 'utf8');
    for (const text of [agents, gate]) {
      expect(text).toContain(head);
      expect(text).toContain(tail);
      expect(text).toContain('#156');
    }
  });
});