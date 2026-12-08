import { describe, it, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '../..');

// The rulebook is the deliverable: docs/usage.md (Subagents you start) names the
// person's verbs over a subagent and the word for one that rests. A manual that
// loses a verb or the word fails here.
describe('docs/usage.md (Subagents you start)', () => {
  it('names the /subagent verbs and the sleeping word', () => {
    const page = readFileSync(join(root, 'docs/usage.md'), 'utf8');
    expect(page).toContain('/subagent stop <number or name>');
    expect(page).toContain('/subagent tell <number or name> <text>');
    expect(page).toContain('/subagent close <number or name>');
    expect(page).toContain('`sleeping`');
  });
});

// The rulebook's peer door: AGENTS.md names the `peer` tool with its verbs and the
// `<peer …>` frame a message lands in. A rulebook that drops either fails here.
describe('AGENTS.md (the peer door)', () => {
  it('names peer (list/tell) and the <peer frame', () => {
    const page = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    expect(page).toContain('`peer` (`list`/`tell`');
    expect(page).toContain('<peer');
  });
});
