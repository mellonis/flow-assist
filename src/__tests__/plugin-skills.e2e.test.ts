// The skills that ship with `plugins-available/ops` are a route into the host's
// manuals (docs/plugins.md, docs/usage.md), never a second contract. This test reads
// each page's own section names and holds each skill to the page it names: a header a
// skill cites must exist in that page, and the skill's text never carries a version
// number — those come from the host (`plugin_new`), not from the skill.
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '..', '..');
const docs = (name: string) => fs.readFileSync(path.join(repo, 'docs', name), 'utf8');

const SKILLS: Array<{ path: string; doc: 'plugins.md' | 'usage.md' }> = [
  { path: path.join(repo, 'plugins-available', 'ops', 'skills', 'plugin-create', 'SKILL.md'), doc: 'plugins.md' },
  { path: path.join(repo, 'plugins-available', 'ops', 'skills', 'plugin-migrate', 'SKILL.md'), doc: 'plugins.md' },
  { path: path.join(repo, 'plugins-available', 'ops', 'skills', 'pipeline-authoring', 'SKILL.md'), doc: 'usage.md' },
  { path: path.join(repo, 'plugins-available', 'ops', 'skills', 'agent-authoring', 'SKILL.md'), doc: 'usage.md' },
];

const body = (skill: string): string => skill.replace(/^---\n[\s\S]*?\n---\n/, '');

// A heading name as the page writes it and as a skill cites it: backticks dropped,
// whitespace collapsed to single spaces (a citation may wrap across lines), lower case.
// Both sides lower-case: the comparison is case-insensitive on purpose.
const normalise = (heading: string): string => heading.replace(/`/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

const sectionsOf = (doc: 'plugins.md' | 'usage.md'): string[] =>
  [...docs(doc).matchAll(/^#{2,3} (.+)$/gm)].map((m) => normalise(m[1]!));

// The section names a skill body cites, each kept as the skill spells it and normalised.
const citationsIn = (skill: string): Array<{ written: string; name: string }> =>
  [...body(skill).matchAll(/«§\s+([^»]+)»/g)].map((m) => {
    const written = m[1]!.replace(/\s+/g, ' ').trim();
    return { written, name: normalise(written) };
  });

// The citations of `skill` that `sections` (its page's own headings) does not hold,
// one message per miss naming the skill, the heading and the page.
const missingCitations = (skill: string, sections: string[], who: string, doc: 'plugins.md' | 'usage.md'): string[] =>
  citationsIn(skill)
    .filter((cited) => !sections.includes(cited.name))
    .map((cited) => `${who} cites «${cited.written}», missing in docs/${doc}`);

describe('the authoring skills', () => {
  test('cite only sections their page really has', () => {
    for (const skill of SKILLS) {
      const text = fs.readFileSync(skill.path, 'utf8');
      expect(citationsIn(text).length, `${skill.path} cites no sections at all`).toBeGreaterThan(0);
      expect(missingCitations(text, sectionsOf(skill.doc), skill.path, skill.doc)).toEqual([]);
    }
  });

  test('a skill bound to usage.md that cites a missing heading fails, naming the page', () => {
    const text = ['---', 'name: fabricated', '---', '', 'A route into docs/usage.md: «§ Agent files», «§ Agent file» and «§ Not a heading».', ''].join('\n');
    const missing = missingCitations(text, sectionsOf('usage.md'), 'a fabricated skill', 'usage.md');
    // «§ Agent file» is a proper substring of the real heading `### Agent files`: a
    // substring match accepts it, the exact heading match rejects it.
    expect(missing).toEqual([
      'a fabricated skill cites «Agent file», missing in docs/usage.md',
      'a fabricated skill cites «Not a heading», missing in docs/usage.md',
    ]);
  });

  test('reads a citation wrapped across lines as one heading', () => {
    const text = 'See «§ Where the files\n  are» in docs/usage.md.\n';
    // The capture itself, so a regex that stops at the newline fails here.
    expect(citationsIn(text).map((c) => c.name)).toEqual(['where the files are']);
    expect(missingCitations(text, sectionsOf('usage.md'), 'a fabricated skill', 'usage.md')).toEqual([]);
  });

  test('carry no version number of their own', () => {
    for (const skill of SKILLS) {
      const text = body(fs.readFileSync(skill.path, 'utf8'));
      expect(text, `${skill.path} names an api number`).not.toMatch(/hostApi.{0,12}\b\d+\b/);
      expect(text, `${skill.path} names a flowtty version`).not.toMatch(/alpha\.\d+/);
    }
  });
});

describe('the skeleton `plugin_new` writes', () => {
  const skeleton = path.join(repo, 'plugins-available', 'ops', 'skills', 'plugin-create', 'skeletons');

  test('every placeholder the tool fills is one the tool has a value for', () => {
    const filled = new Set(['___NAME___', '___DESCRIPTION___', '___HOST_API___', '___FLOWTTY___']);
    for (const rel of ['manifest.json', 'package.json', 'src/index.ts', 'README.md']) {
      const text = fs.readFileSync(path.join(skeleton, rel), 'utf8');
      for (const found of text.matchAll(/___[A-Z]+?___/g)) {
        expect(filled.has(found[0]), `${rel} has a placeholder ${found[0]} the tool does not fill`).toBe(true);
      }
    }
  });

  test('the entry module mentions no version number', () => {
    const text = fs.readFileSync(path.join(skeleton, 'src', 'index.ts'), 'utf8');
    expect(text).not.toMatch(/hostApi:\s*\d/);
    expect(text).not.toMatch(/alpha\.\d+/);
  });
});
