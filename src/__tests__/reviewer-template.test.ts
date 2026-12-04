import { describe, it, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '../..');

// The page's fenced code blocks: the lines between an opening fence and its closing fence,
// with the paragraph that opens each block (the lines right before it).
function fencedBlocks(markdown: string): { info: string; body: string; intro: string }[] {
  const lines = markdown.split('\n');
  const blocks: { info: string; body: string; intro: string }[] = [];
  let i = 0;
  while (i < lines.length) {
    const open = lines[i].match(/^```(\S*)\s*$/);
    if (!open) {
      i++;
      continue;
    }
    const close = lines.findIndex((line, k) => k > i && /^```\s*$/.test(line));
    if (close < 0) break;
    const intro: string[] = [];
    let k = i - 1;
    // skip the one blank line between the paragraph and the fence
    if (k >= 0 && lines[k].trim() === '') k--;
    for (; k >= 0 && lines[k].trim() !== ''; k--) intro.unshift(lines[k].trim());
    blocks.push({ info: open[1], body: lines.slice(i + 1, close).join('\n'), intro: intro.join(' ') });
    i = close + 1;
  }
  return blocks;
}

describe('the documented reviewer template', () => {
  it('the documented reviewer template ends in the verdict lines', () => {
    const page = readFileSync(join(root, 'docs/usage.md'), 'utf8');
    const verdicts = fencedBlocks(page).filter(
      (b) => b.body.includes('Verdict: approve') && b.body.includes('Verdict: needs fixes'),
    );
    expect(verdicts).toHaveLength(1);
    const block = verdicts[0];
    // The block is the reviewer.md agent file's template, named by the paragraph that opens it.
    expect(block.info).toBe('markdown');
    expect(block.intro).toContain('reviewer.md');
    // The verdict lines end the template.
    expect(block.body.trimEnd().split('\n').slice(-4).join('\n')).toBe(
      'End your report with exactly one line:\nVerdict: approve\nor\nVerdict: needs fixes: <one line per finding>',
    );
  });
});
