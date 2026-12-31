// The skills a server serves (SEP-2640): the plugin's own frontmatter reader, the id
// derivation and validation, the listing hash, and the verified read.
import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import { parseFrontmatter } from '../frontmatter.ts';
import { SKILL_LIMITS, SKILL_SEGMENT, bindSkill, listSkills, listingHash, readSkill, type SkillRecord } from '../skills.ts';

// Equal to the host's `PLUGIN_SKILL_ID` (src/assistant/plugin-skills.ts:9) — restated,
// never imported: the plugin is a guest.
const PLUGIN_SKILL_ID = /^mcp\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}){1,}$/;

const digestOf = (text: string): string => 'sha256:' + createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
const bytesOf = (text: string): number => Buffer.byteLength(text, 'utf8');
const resource = (uri: string, digest = 'sha256:' + 'a'.repeat(64), size = 10) => ({ uri, digest, size });

function skillEntry(uri: string, over: { frontmatter?: unknown; resources?: unknown; extra?: Record<string, unknown> } = {}) {
  const root = uri.endsWith('/SKILL.md') ? uri.slice(0, -'/SKILL.md'.length) : uri;
  const segment = root.split('/').pop() ?? '';
  const { extra } = over;
  return {
    uri,
    frontmatter: 'frontmatter' in over ? over.frontmatter : { name: segment, description: 'Does the thing' },
    resources: 'resources' in over ? over.resources : [resource(uri)],
    ...(extra ?? {}),
  };
}

describe('the frontmatter reader', () => {
  test('plain, quoted, folded and literal values read as JSON', () => {
    const text = [
      '---',
      'name: git-workflow',
      "description: Follow the team's rules # a comment",
      'quoted: "say \\"hi\\""',
      "single: 'it''s fine'",
      'folded: >',
      '  one',
      '  two',
      'literal: |',
      '  line one',
      '  line two',
      '---',
      'The body.',
    ].join('\n');
    expect(parseFrontmatter(text)).toEqual({
      ok: true,
      frontmatter: {
        name: 'git-workflow',
        description: "Follow the team's rules",
        quoted: 'say "hi"',
        single: "it's fine",
        folded: 'one two',
        literal: 'line one\nline two',
      },
    });
  });

  test('a list and a nested map read as JSON', () => {
    const text = [
      '---',
      'name: git-workflow',
      'description: Rules',
      'tags:',
      '  - git',
      '  - review',
      'allowed:',
      '- Read',
      '- Write',
      'metadata:',
      '  version: 2.1.0',
      '  author:',
      '    name: Ana',
      '---',
      'Body.',
    ].join('\n');
    expect(parseFrontmatter(text)).toEqual({
      ok: true,
      frontmatter: {
        name: 'git-workflow',
        description: 'Rules',
        tags: ['git', 'review'],
        allowed: ['Read', 'Write'],
        metadata: { version: '2.1.0', author: { name: 'Ana' } },
      },
    });
  });

  test('a file with no header has empty frontmatter', () => {
    expect(parseFrontmatter('Just instructions.\n')).toEqual({ ok: true, frontmatter: {} });
  });

  test('a header that never closes is refused', () => {
    expect(parseFrontmatter('---\nname: x\ndescription: y\n')).toEqual({ ok: false, message: 'the header is not closed — a second --- line is missing' });
  });
});

describe('the skill id and its limits', () => {
  test('a segment is one to 64 name characters; the limits are the spec\'s plus the 32 KiB SKILL.md cap', () => {
    expect(SKILL_SEGMENT.test('a')).toBe(true);
    expect(SKILL_SEGMENT.test('A-b_c.d')).toBe(true);
    expect(SKILL_SEGMENT.test('.a')).toBe(false);
    expect(SKILL_SEGMENT.test('a/b')).toBe(false);
    expect(SKILL_SEGMENT.test('a'.repeat(65))).toBe(false);
    expect(SKILL_LIMITS).toEqual({ resources: 512, bytes: 16 * 1024 * 1024, skillCap: 32 * 1024 });
  });

  test('the id grammar is the host\'s: mcp/<server>/<skill-path>, three segments or more', () => {
    expect(PLUGIN_SKILL_ID.test('mcp/webstorm/git-workflow')).toBe(true);
    expect(PLUGIN_SKILL_ID.test('mcp/webstorm/acme/billing/refunds')).toBe(true);
    expect(PLUGIN_SKILL_ID.test('mcp/webstorm')).toBe(false);
    expect(PLUGIN_SKILL_ID.test('mcp/webstorm/a//b')).toBe(false);
  });
});

describe('the listing', () => {
  test('skill URIs become ids under the server key, one segment or many, matching the host grammar', () => {
    const lines: string[] = [];
    const entries = [
      skillEntry('skill://git-workflow/SKILL.md'),
      skillEntry('skill://acme/billing/refunds/SKILL.md', {
        resources: [resource('skill://acme/billing/refunds/SKILL.md'), resource('skill://acme/billing/refunds/examples/email.md')],
      }),
    ];
    const offered = listSkills('webstorm', entries, (l) => lines.push(l));
    expect(offered.map((s) => s.id)).toEqual(['mcp/webstorm/git-workflow', 'mcp/webstorm/acme/billing/refunds']);
    for (const s of offered) expect(PLUGIN_SKILL_ID.test(s.id)).toBe(true);
    expect(offered[0]).toMatchObject({ name: 'git-workflow', description: 'Does the thing', path: 'skill://git-workflow/SKILL.md', filePaths: ['SKILL.md'] });
    expect(offered[1]!.filePaths).toEqual(['SKILL.md', 'examples/email.md']);
    expect(offered[0]!.hash).toBe(listingHash([resource('skill://git-workflow/SKILL.md')]));
    expect(lines).toEqual([]);
  });

  test('SKILL.md is the first file path even when the listing puts it last', () => {
    const offered = listSkills('webstorm', [skillEntry('skill://git-workflow/SKILL.md', {
      resources: [resource('skill://git-workflow/references/n.md'), resource('skill://git-workflow/SKILL.md')],
    })], () => {});
    expect(offered[0]!.filePaths).toEqual(['SKILL.md', 'references/n.md']);
  });

  test('a server key that is not a valid skill-id segment un-offers every skill with one line', () => {
    const lines: string[] = [];
    const offered = listSkills('bad key', [skillEntry('skill://git-workflow/SKILL.md')], (l) => lines.push(l));
    expect(offered).toEqual([]);
    expect(lines).toEqual(['bad key: skills not offered — the server\'s name is not a valid skill-id segment']);
  });

  test('the hash is over uri and digest in listing order; a reorder or a changed digest moves it', () => {
    const a = resource('skill://g/SKILL.md', 'sha256:aa', 1);
    const b = resource('skill://g/references/n.md', 'sha256:bb', 2);
    const h = listingHash([a, b]);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(listingHash([b, a])).not.toBe(h);
    expect(listingHash([a, { ...b, digest: 'sha256:cc' }])).not.toBe(h);
  });

  test('ttlMs and cacheScope on an entry are ignored', () => {
    const plain = listSkills('webstorm', [skillEntry('skill://git-workflow/SKILL.md')], () => {});
    const cached = listSkills('webstorm', [skillEntry('skill://git-workflow/SKILL.md', { extra: { ttlMs: 60000, cacheScope: 'session' } })], () => {});
    expect(cached).toEqual(plain);
  });

  test('every reason a skill is not offered is said once, in its own words', () => {
    const cases: Array<[string, unknown[], string, string[]]> = [
      ['dynamic', [skillEntry('skill://git-workflow/SKILL.md', { resources: 'dynamic' })],
        'webstorm: skill «skill://git-workflow/SKILL.md» not offered — its resources are dynamic, so there is no fixed content to approve', []],
      ['own SKILL.md not listed', [skillEntry('skill://git-workflow/SKILL.md', { resources: [resource('skill://git-workflow/other.md')] })],
        'webstorm: skill «skill://git-workflow/SKILL.md» not offered — its own SKILL.md is not listed in its resources', []],
      ['listed twice', [skillEntry('skill://git-workflow/SKILL.md', { resources: [resource('skill://git-workflow/SKILL.md'), resource('skill://git-workflow/SKILL.md')] })],
        'webstorm: skill «skill://git-workflow/SKILL.md» not offered — its SKILL.md is listed twice', []],
      ['a resource outside the root', [skillEntry('skill://git-workflow/SKILL.md', { resources: [resource('skill://git-workflow/SKILL.md'), resource('skill://other/x.md')] })],
        'webstorm: skill «skill://git-workflow/SKILL.md» not offered — a resource is not this skill\'s SKILL.md or a file under its root: skill://other/x.md', []],
      ['same path under another scheme', [
        skillEntry('skill://acme/billing/refunds/SKILL.md'),
        skillEntry('github://acme/billing/refunds/SKILL.md'),
      ], 'webstorm: skill «github://acme/billing/refunds/SKILL.md» not offered — another skill of this server serves the same path: skill://acme/billing/refunds/SKILL.md', ['mcp/webstorm/acme/billing/refunds']],
      ['the last segment is not the frontmatter name', [skillEntry('skill://git-workflow/SKILL.md', { frontmatter: { name: 'other', description: 'x' } })],
        'webstorm: skill «skill://git-workflow/SKILL.md» not offered — its uri names «git-workflow», its frontmatter names «other»', []],
      ['past 512 resources', [skillEntry('skill://git-workflow/SKILL.md', { resources: [resource('skill://git-workflow/SKILL.md'), ...Array.from({ length: 512 }, (_, i) => resource(`skill://git-workflow/f${i}.md`))] })],
        'webstorm: skill «skill://git-workflow/SKILL.md» not offered — it lists 513 resources — the limit is 512', []],
      ['past 16 MiB in all', [skillEntry('skill://git-workflow/SKILL.md', { resources: [resource('skill://git-workflow/SKILL.md', undefined, 1), resource('skill://git-workflow/big.md', undefined, 16 * 1024 * 1024)] })],
        'webstorm: skill «skill://git-workflow/SKILL.md» not offered — its resources total 16777217 bytes — the limit is 16777216', []],
      ['a SKILL.md past 32 KiB', [skillEntry('skill://git-workflow/SKILL.md', { resources: [resource('skill://git-workflow/SKILL.md', undefined, 32 * 1024 + 1)] })],
        'webstorm: skill «skill://git-workflow/SKILL.md» not offered — its SKILL.md is larger than 32 KiB', []],
      ['an invalid path segment', [skillEntry('skill://a//b/SKILL.md')],
        'webstorm: skill «skill://a//b/SKILL.md» not offered — its path is not a valid skill id', []],
      ['no frontmatter name', [skillEntry('skill://git-workflow/SKILL.md', { frontmatter: { description: 'x' } })],
        'webstorm: skill «skill://git-workflow/SKILL.md» not offered — its frontmatter names no skill', []],
      ['no frontmatter description', [skillEntry('skill://git-workflow/SKILL.md', { frontmatter: { name: 'git-workflow' } })],
        'webstorm: skill «skill://git-workflow/SKILL.md» not offered — its frontmatter has no description', []],
    ];
    for (const [what, entries, line, ids] of cases) {
      const lines: string[] = [];
      const offered = listSkills('webstorm', entries, (l) => lines.push(l));
      expect({ what, ids: offered.map((s) => s.id), lines }).toEqual({ what, ids, lines: [line] });
    }
  });
});

describe('the verified read', () => {
  const skillText = '---\nname: git-workflow\ndescription: Follow the team rules\n---\n\nThe work.\n';
  const uri = 'skill://git-workflow/SKILL.md';
  const record = (over: { frontmatter?: Record<string, unknown>; resources?: Array<{ uri: string; digest: string; size: number }> } = {}): SkillRecord => {
    const resources = over.resources ?? [{ uri, digest: digestOf(skillText), size: bytesOf(skillText) }];
    const frontmatter = over.frontmatter ?? { name: 'git-workflow', description: 'Follow the team rules' };
    return listSkills('webstorm', [{ uri, frontmatter, resources }], () => {})[0]!;
  };
  const reader = (contents: Array<{ uri?: string; text?: string; blob?: string }> | undefined) => {
    const seen: string[] = [];
    return {
      seen,
      async readResource(u: string) {
        seen.push(u);
        return contents === undefined ? {} : { contents };
      },
    };
  };

  test('reads the SKILL.md and a listed supporting file from the passed client, never cached', async () => {
    const guide = 'Guide text.\n';
    const guideUri = 'skill://git-workflow/references/guide.md';
    const rec = record({
      resources: [
        { uri, digest: digestOf(skillText), size: bytesOf(skillText) },
        { uri: guideUri, digest: digestOf(guide), size: bytesOf(guide) },
      ],
    });
    const client = reader([{ uri, text: skillText }]);
    expect(await readSkill(rec, undefined, client)).toEqual({ ok: true, text: skillText });
    // Nothing is cached: the second read asks the server again.
    expect(await readSkill(rec, undefined, client)).toEqual({ ok: true, text: skillText });
    expect(client.seen).toEqual([uri, uri]);
    const guideClient = reader([{ uri: guideUri, text: guide }]);
    expect(await readSkill(rec, 'references/guide.md', guideClient)).toEqual({ ok: true, text: guide });
    expect(guideClient.seen).toEqual([guideUri]);
  });

  test('the bound skill answers read through the same verified path', async () => {
    const rec = record();
    const bound = bindSkill(rec, reader([{ uri, text: skillText }]));
    expect(bound.id).toBe('mcp/webstorm/git-workflow');
    expect(PLUGIN_SKILL_ID.test(bound.id)).toBe(true);
    expect(await bound.read()).toEqual({ ok: true, text: skillText });
  });

  test('a file the listing does not name is not read, and the client is never asked', async () => {
    const rec = record();
    const client = reader([{ uri, text: skillText }]);
    expect(await readSkill(rec, 'references/other.md', client)).toEqual({
      ok: false,
      message: 'the file «references/other.md» is not in the server\'s listing of this skill — not read',
    });
    expect(client.seen).toEqual([]);
  });

  test('a read whose digest does not match the listing is refused with the skill id to run again', async () => {
    const rec = record({ resources: [{ uri, digest: digestOf('x'.repeat(bytesOf(skillText))), size: bytesOf(skillText) }] });
    const client = reader([{ uri, text: skillText }]);
    expect(await readSkill(rec, undefined, client)).toEqual({
      ok: false,
      message: 'the file «SKILL.md» does not match its listing — the server\'s skill has changed; run /skill mcp/webstorm/git-workflow again',
    });
  });

  test('a read whose byte length does not match the listing size is refused the same way', async () => {
    const rec = record({ resources: [{ uri, digest: digestOf(skillText), size: bytesOf(skillText) + 1 }] });
    const client = reader([{ uri, text: skillText }]);
    expect(await readSkill(rec, undefined, client)).toEqual({
      ok: false,
      message: 'the file «SKILL.md» does not match its listing — the server\'s skill has changed; run /skill mcp/webstorm/git-workflow again',
    });
  });

  test('a base64 blob content item is refused, never decoded', async () => {
    const rec = record();
    const client = reader([{ uri, blob: Buffer.from(skillText).toString('base64') }]);
    expect(await readSkill(rec, undefined, client)).toEqual({ ok: false, message: 'the file «SKILL.md» came back as base64, not text — not read' });
  });

  test('an empty or missing contents list is refused', async () => {
    const rec = record();
    for (const client of [reader([]), reader(undefined)]) {
      expect(await readSkill(rec, undefined, client)).toEqual({ ok: false, message: 'the file «SKILL.md» was not read — the server returned no content' });
    }
  });

  test('the SKILL.md\'s frontmatter is compared field by field with the listing; a difference names the field', async () => {
    const differed = '---\nname: git-workflow\ndescription: Another thing\n---\n\nThe work.\n';
    const rec = record({ resources: [{ uri, digest: digestOf(differed), size: bytesOf(differed) }] });
    const client = reader([{ uri, text: differed }]);
    expect(await readSkill(rec, undefined, client)).toEqual({
      ok: false,
      message: 'the file «SKILL.md» does not match its listing — the server\'s skill has changed; run /skill mcp/webstorm/git-workflow again (frontmatter: key «description» differs)',
    });
  });

  test('a key the listing has and the file does not names that key', async () => {
    const rec = record({
      frontmatter: { name: 'git-workflow', description: 'Follow the team rules', license: 'MIT' },
      resources: [{ uri, digest: digestOf(skillText), size: bytesOf(skillText) }],
    });
    const client = reader([{ uri, text: skillText }]);
    expect(await readSkill(rec, undefined, client)).toEqual({
      ok: false,
      message: 'the file «SKILL.md» does not match its listing — the server\'s skill has changed; run /skill mcp/webstorm/git-workflow again (frontmatter: key «license» is in the listing and not in the file)',
    });
  });

  test('a read that rejects answers { ok: false } in its own words', async () => {
    const guideUri = 'skill://git-workflow/references/guide.md';
    const rec = record({
      resources: [
        { uri, digest: digestOf(skillText), size: bytesOf(skillText) },
        { uri: guideUri, digest: digestOf('guide\n'), size: bytesOf('guide\n') },
      ],
    });
    const client = { async readResource(): Promise<never> { throw new Error('the connection is closed'); } };
    expect(await readSkill(rec, undefined, client)).toEqual({
      ok: false,
      message: 'the file «SKILL.md» was not read — the connection is closed',
    });
    expect(await readSkill(rec, 'references/guide.md', client)).toEqual({
      ok: false,
      message: 'the file «references/guide.md» was not read — the connection is closed',
    });
  });

  test('a numeric or boolean frontmatter value the server sends as JSON matches the file\'s plain scalar', async () => {
    const withMeta = '---\nname: git-workflow\ndescription: Follow the team rules\nmetadata:\n  version: 2.1\ndraft: false\n---\n\nThe work.\n';
    const rec = record({
      frontmatter: { name: 'git-workflow', description: 'Follow the team rules', metadata: { version: 2.1 }, draft: false },
      resources: [{ uri, digest: digestOf(withMeta), size: bytesOf(withMeta) }],
    });
    const client = reader([{ uri, text: withMeta }]);
    expect(await readSkill(rec, undefined, client)).toEqual({ ok: true, text: withMeta });
    // A number that reads differently is still a difference.
    const differ = withMeta.replace('version: 2.1', 'version: 2.2');
    const rec2 = record({
      frontmatter: { name: 'git-workflow', description: 'Follow the team rules', metadata: { version: 2.1 }, draft: false },
      resources: [{ uri, digest: digestOf(differ), size: bytesOf(differ) }],
    });
    expect(await readSkill(rec2, undefined, reader([{ uri, text: differ }]))).toEqual({
      ok: false,
      message: 'the file «SKILL.md» does not match its listing — the server\'s skill has changed; run /skill mcp/webstorm/git-workflow again (frontmatter: key «metadata» differs)',
    });
  });

  test('a supporting file over 40000 characters is cut the way the host cuts one, without splitting a surrogate pair', async () => {
    const long = 'a'.repeat(39_999) + '😀' + 'b'; // 40 002 UTF-16 code units
    const guideUri = 'skill://git-workflow/references/long.md';
    const rec = record({
      resources: [
        { uri, digest: digestOf(skillText), size: bytesOf(skillText) },
        { uri: guideUri, digest: digestOf(long), size: bytesOf(long) },
      ],
    });
    const client = reader([{ uri: guideUri, text: long }]);
    expect(await readSkill(rec, 'references/long.md', client)).toEqual({
      ok: true,
      text: 'a'.repeat(39_999) + '\n… [cut: 40002 characters in all]',
    });
  });

  test('a supporting file resolves under the skill root by joining with /', async () => {
    const base = 'skill://acme/billing/SKILL.md';
    const guideUri = 'skill://acme/billing/references/n.md';
    const body = '---\nname: billing\ndescription: Bills\n---\n\nBody.\n';
    const guide = 'n\n';
    const rec = listSkills('webstorm', [{
      uri: base,
      frontmatter: { name: 'billing', description: 'Bills' },
      resources: [
        { uri: base, digest: digestOf(body), size: bytesOf(body) },
        { uri: guideUri, digest: digestOf(guide), size: bytesOf(guide) },
      ],
    }], () => {})[0]!;
    for (const file of ['references/n.md', '/references/n.md']) {
      const client = reader([{ uri: guideUri, text: guide }]);
      expect(await readSkill(rec, file, client)).toEqual({ ok: true, text: guide });
      expect(client.seen).toEqual(['skill://acme/billing/references/n.md']);
    }
  });
});
