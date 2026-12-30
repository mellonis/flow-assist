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
];

const body = (skill: string): string => skill.replace(/^---\n[\s\S]*?\n---\n/, '');

const sectionsOf = (doc: 'plugins.md' | 'usage.md'): string[] =>
  [...docs(doc).matchAll(/^#{2,3} (.+)$/gm)]
    .map((m) => m[1]!.trim().toLowerCase().replace(/`/g, ''));

describe('the authoring skills', () => {
  test('cite only sections their page really has', () => {
    for (const skill of SKILLS) {
      const sections = sectionsOf(skill.doc);
      const text = fs.readFileSync(skill.path, 'utf8');
      const cited = [...body(text).matchAll(/«§\s+([^»]+)»/g)].map((m) => m[1]!.trim().toLowerCase().replace(/`/g, ''));
      expect(cited.length, `${skill.path} cites no sections at all`).toBeGreaterThan(0);
      for (const c of cited) {
        expect(sections.join('\n'), `${skill.path} cites «${c}», missing in docs/${skill.doc}`).toContain(c);
      }
    }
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
