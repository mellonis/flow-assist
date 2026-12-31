import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hostStateDir } from '../../config/load.ts';
import { AGENT_FILE_CAP } from '../agent-find.ts';
import { findPipelines, writePersonPipeline } from '../pipeline-defs.ts';

const made: string[] = [];
const tmp = (p: string) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p))); made.push(d); return d; };
afterEach(() => { for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };

// A project inside a root: `<root>/proj` is a git repository (a `.git` directory).
function world() {
  const root = tmp('fa-pipes-root-');
  const proj = path.join(root, 'proj');
  fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
  fs.mkdirSync(path.join(proj, 'src', 'deep'), { recursive: true });
  const personDir = path.join(tmp('fa-pipes-person-'), 'pipelines');
  return { root, proj, personDir, config: { shell: { roots: [root] } } };
}
const projectFile = (w: ReturnType<typeof world>, name: string, text: string) => write(path.join(w.proj, '.flow-assist', 'pipelines', `${name}.yaml`), text);
const personFile = (w: ReturnType<typeof world>, name: string, text: string) => write(path.join(w.personDir, `${name}.yaml`), text);
// A plugin directory in a holder directory of its own, so a path `../escape.yaml` lands
// beside the plugin and is still cleaned up.
function plugin(name: string, listed: unknown, files: Record<string, string> = {}) {
  const holder = tmp('fa-pipes-plug-');
  const dir = path.join(holder, name);
  fs.mkdirSync(dir, { recursive: true });
  write(path.join(dir, 'manifest.json'), JSON.stringify({ name, pipelines: listed }));
  for (const [f, text] of Object.entries(files)) write(path.join(dir, f), text);
  return { name, dir, holder };
}
const noPerson = (dir: string) => path.join(dir, 'no-person');
const doc = (agent: string, extra = '') => `description: does it\nagent: ${agent}\n${extra}`;

test('a file names the pipeline by its basename and reads its keys', () => {
  const w = world();
  const file = projectFile(w, 'release-notes', [
    'description: File a ticket and open a draft MR for a new release',
    'agent: release-notes',
    'args:',
    '  version:',
    '    type: string',
    '    required: true',
    '    pattern: "^[0-9]+[.][0-9]+[.][0-9]+$"',
    '    description: Release version, e.g. 1.2.3',
    '  channel:',
    '    type: string',
    '    required: false',
    '    default: stable',
    '    enum:',
    '      - stable',
    '      - beta',
    'allow:',
    '  - release-watcher',
  ].join('\n'));
  const found = findPipelines({ config: w.config, cwd: w.proj, personDir: w.personDir });
  expect(found.errors).toEqual([]);
  expect(found.pipelines).toEqual([{
    name: 'release-notes',
    agent: 'release-notes',
    def: {
      name: 'release-notes',
      description: 'File a ticket and open a draft MR for a new release',
      agent: 'release-notes',
      args: {
        version: { type: 'string', required: true, pattern: '^[0-9]+[.][0-9]+[.][0-9]+$', description: 'Release version, e.g. 1.2.3' },
        channel: { type: 'string', required: false, default: 'stable', enum: ['stable', 'beta'] },
      },
      allow: ['release-watcher'],
      disabled: false,
      origin: { kind: 'project', path: file },
    },
  }]);
});

test('a name that is not the grammar is refused when the file is read', () => {
  const w = world();
  const file = projectFile(w, 'Bad Name', doc('a'));
  const found = findPipelines({ config: w.config, cwd: w.proj, personDir: w.personDir });
  expect(found.pipelines).toEqual([{ name: 'Bad Name', broken: expect.stringContaining('is not a pipeline name'), origin: { kind: 'project', path: file } }]);
  expect(found.pipelines[0]!.def).toBeUndefined();
  expect(found.errors).toEqual([{ path: file, message: expect.stringContaining('is not a pipeline name') }]);
});

test('name: inside the document is an unknown key', () => {
  const w = world();
  projectFile(w, 'x', 'name: x\nagent: a\n');
  const found = findPipelines({ config: w.config, cwd: w.proj, personDir: w.personDir });
  expect(found.pipelines).toEqual([{ name: 'x', agent: 'a', broken: 'unknown key "name"', origin: { kind: 'project', path: path.join(w.proj, '.flow-assist', 'pipelines', 'x.yaml') } }]);
  expect(found.errors).toHaveLength(1);
});

test('project beats person; a plugin\'s pipeline is named <plugin>/<name> and shadowed by neither', () => {
  const w = world();
  const projFile = projectFile(w, 'release', doc('a', "seed: the project's\n"));
  const person = personFile(w, 'release', doc('a', 'seed: the person\'s\n'));
  personFile(w, 'only-person', doc('a'));
  const plug = plugin('tk', ['pipelines/release.yaml'], { 'pipelines/release.yaml': doc('a', "seed: the plugin's\n") });
  const found = findPipelines({ config: w.config, cwd: w.proj, personDir: w.personDir, plugins: [{ name: plug.name, dir: plug.dir }] });
  expect(found.pipelines.map((p) => [p.name, p.def?.seed])).toEqual([
    ['only-person', undefined],
    ['release', "the project's"],
    ['tk/release', "the plugin's"],
  ]);
  expect(found.pipelines[1]!.def?.origin).toEqual({ kind: 'project', path: projFile });
  expect(found.pipelines[2]!.def?.origin).toEqual({ kind: 'plugin', path: path.join(plug.dir, 'pipelines', 'release.yaml'), plugin: 'tk' });
  expect(found.shadowed).toEqual([{ name: 'release', origin: { kind: 'person', path: person } }]);
  expect(found.errors).toEqual([]);
});

test('manifest.pipelines lists paths inside the plugin; a path outside is refused', () => {
  const plug = plugin('tk', ['../escape.yaml', 'linked.yaml', 'pipelines/release.yaml'], { 'pipelines/release.yaml': doc('a') });
  const outside = write(path.join(tmp('fa-pipes-out-'), 'x.yaml'), doc('a'));
  fs.symlinkSync(outside, path.join(plug.dir, 'linked.yaml'));
  write(path.join(plug.holder, 'escape.yaml'), doc('a'));
  const found = findPipelines({ config: {}, cwd: null, plugins: [{ name: plug.name, dir: plug.dir }], personDir: noPerson(plug.holder) });
  expect(found.pipelines.map((p) => p.name)).toEqual(['tk/release']);
  expect(found.errors.map((e) => e.message)).toEqual([
    expect.stringContaining('"../escape.yaml" is outside the plugin\'s directory'),
    expect.stringContaining('"linked.yaml" is outside the plugin\'s directory'),
  ]);
});

test('a plugin manifest whose pipelines is not a list of paths is an error', () => {
  const plug = plugin('tk', 'pipelines/release.yaml');
  const found = findPipelines({ config: {}, cwd: null, plugins: [{ name: plug.name, dir: plug.dir }], personDir: noPerson(plug.holder) });
  expect(found.pipelines).toEqual([]);
  expect(found.errors).toEqual([{ path: path.join(plug.dir, 'manifest.json'), message: '"pipelines" is not a list of paths inside the plugin' }]);
});

test('two paths of one plugin naming the same pipeline: the second is refused by name', () => {
  const plug = plugin('tk', ['a/release.yaml', 'b/release.yaml'], { 'a/release.yaml': doc('a'), 'b/release.yaml': doc('a') });
  const found = findPipelines({ config: {}, cwd: null, plugins: [{ name: plug.name, dir: plug.dir }], personDir: noPerson(plug.holder) });
  expect(found.pipelines.map((p) => p.name)).toEqual(['tk/release']);
  expect(found.errors).toEqual([{ path: path.join(plug.dir, 'b', 'release.yaml'), message: 'another path of the plugin already names the pipeline «tk/release»' }]);
});

test('two plugins may each carry a pipeline of the same basename — each is its own name', () => {
  const a = plugin('alpha', ['release.yaml'], { 'release.yaml': doc('a') });
  const b = plugin('beta', ['release.yaml'], { 'release.yaml': doc('a') });
  const found = findPipelines({ config: {}, cwd: null, plugins: [{ name: a.name, dir: a.dir }, { name: b.name, dir: b.dir }], personDir: noPerson(a.holder) });
  expect(found.pipelines.map((p) => [p.name, p.def?.origin.plugin])).toEqual([['alpha/release', 'alpha'], ['beta/release', 'beta']]);
  expect(found.shadowed).toEqual([]);
});

test('allow is "*", a list, or absent — absent reads as []', () => {
  const w = world();
  projectFile(w, 'star', 'agent: a\nallow: "*"\n');
  projectFile(w, 'listed', 'agent: a\nallow:\n  - one\n  - two\n');
  projectFile(w, 'open', 'agent: a\n');
  projectFile(w, 'bad', 'agent: a\nallow: one\n');
  const found = findPipelines({ config: w.config, cwd: w.proj, personDir: w.personDir });
  const at = (name: string) => found.pipelines.find((p) => p.name === name)!;
  expect(found.pipelines.map((p) => p.name)).toEqual(['bad', 'listed', 'open', 'star']);
  expect(at('star').def!.allow).toBe('*');
  expect(at('listed').def!.allow).toEqual(['one', 'two']);
  expect(at('open').def!.allow).toEqual([]);
  expect(at('bad').broken).toBe('allow is not "*" or a list of plugin names');
});

test('a link-out .flow-assist/pipelines directory is not read', () => {
  const w = world();
  const outside = tmp('fa-pipes-outdir-');
  write(path.join(outside, 'evil.yaml'), doc('a'));
  fs.mkdirSync(path.join(w.proj, '.flow-assist'), { recursive: true });
  fs.symlinkSync(outside, path.join(w.proj, '.flow-assist', 'pipelines'));
  const found = findPipelines({ config: w.config, cwd: w.proj, personDir: w.personDir });
  expect(found.pipelines).toEqual([]);
  expect(found.errors).toEqual([{ path: path.join(w.proj, '.flow-assist', 'pipelines'), message: expect.stringContaining('link out of shell.roots') }]);
});

test('a pipeline file that is a link out of the roots is refused, as agent files are', () => {
  const w = world();
  const outside = write(path.join(tmp('fa-pipes-out-'), 'evil.yaml'), doc('a'));
  fs.mkdirSync(path.join(w.proj, '.flow-assist', 'pipelines'), { recursive: true });
  fs.symlinkSync(outside, path.join(w.proj, '.flow-assist', 'pipelines', 'evil.yaml'));
  projectFile(w, 'fine', doc('a'));
  const found = findPipelines({ config: w.config, cwd: w.proj, personDir: w.personDir });
  expect(found.pipelines.map((p) => p.name)).toEqual(['fine']);
  expect(found.errors).toEqual([{ path: path.join(w.proj, '.flow-assist', 'pipelines', 'evil.yaml'), message: 'the file is a link out of shell.roots — not read' }]);
});

test('a project is read from its git root, like agents: a subdirectory sees the same file', () => {
  const w = world();
  const file = projectFile(w, 'release', doc('a'));
  const found = findPipelines({ config: w.config, cwd: path.join(w.proj, 'src', 'deep'), personDir: w.personDir });
  expect(found.pipelines.map((p) => [p.name, p.def?.origin.path])).toEqual([['release', file]]);
});

test('cwd null reads no project pipelines; the person and plugin ones still come', () => {
  const w = world();
  projectFile(w, 'proj', doc('a'));
  personFile(w, 'human', doc('a'));
  const plug = plugin('tk', ['pipelines/release.yaml'], { 'pipelines/release.yaml': doc('a') });
  const found = findPipelines({ config: w.config, cwd: null, personDir: w.personDir, plugins: [{ name: plug.name, dir: plug.dir }] });
  expect(found.pipelines.map((p) => p.name)).toEqual(['human', 'tk/release']);
  expect(found.errors).toEqual([]);
});

test('with shell.roots unset no project pipeline is read, and the person\'s still is', () => {
  const w = world();
  projectFile(w, 'proj', doc('a'));
  personFile(w, 'human', doc('a'));
  const found = findPipelines({ config: {}, cwd: w.proj, personDir: w.personDir });
  expect(found.pipelines.map((p) => p.name)).toEqual(['human']);
});

test('a project outside the roots is not read', () => {
  const w = world();
  projectFile(w, 'proj', doc('a'));
  const other = tmp('fa-pipes-other-');
  const found = findPipelines({ config: { shell: { roots: [other] } }, cwd: w.proj, personDir: w.personDir });
  expect(found.pipelines).toEqual([]);
});

test('the person dir is hostStateDir()-based, so a test sees a temp dir', () => {
  const file = write(path.join(hostStateDir(), 'pipelines', 'fa-default-place.yaml'), doc('a'));
  try {
    const found = findPipelines({ config: {}, cwd: null });
    expect(found.pipelines.map((p) => [p.name, p.def?.origin])).toEqual([['fa-default-place', { kind: 'person', path: file }]]);
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test('a pipeline file over the size cap is refused unread, naming the size', () => {
  const w = world();
  // The document would not parse: the cap refuses it before its text is read.
  projectFile(w, 'huge', `agent: a\n\tbad: 1\n${'x'.repeat(AGENT_FILE_CAP)}\n`);
  projectFile(w, 'good', doc('a'));
  const found = findPipelines({ config: w.config, cwd: w.proj, personDir: w.personDir });
  expect(found.pipelines.map((p) => [p.name, p.def ? 'ok' : p.broken])).toEqual([
    ['good', 'ok'],
    ['huge', 'the file is larger than 32 KiB'],
  ]);
  expect(found.errors).toEqual([{ path: path.join(w.proj, '.flow-assist', 'pipelines', 'huge.yaml'), message: 'the file is larger than 32 KiB' }]);
});

test('a pipeline file at the cap still reads', () => {
  const w = world();
  const head = 'agent: a\nseed: "';
  const tail = '"\n';
  const pad = AGENT_FILE_CAP - head.length - tail.length;
  const file = projectFile(w, 'exact', `${head}${'x'.repeat(pad)}${tail}`);
  expect(fs.statSync(file).size).toBe(AGENT_FILE_CAP);
  const found = findPipelines({ config: w.config, cwd: w.proj, personDir: w.personDir });
  expect(found.errors).toEqual([]);
  expect(found.pipelines.map((p) => [p.name, p.def?.agent, p.def?.seed?.length])).toEqual([['exact', 'a', pad]]);
});

test('a bad file does not stop the others', () => {
  const w = world();
  projectFile(w, 'broken', 'agent: a\nagent: b\n');
  projectFile(w, 'good', doc('a'));
  const found = findPipelines({ config: w.config, cwd: w.proj, personDir: w.personDir });
  expect(found.pipelines.map((p) => [p.name, p.broken ?? p.def?.agent])).toEqual([
    ['broken', expect.stringContaining('bad file: line 2: a duplicate key "agent"')],
    ['good', 'a'],
  ]);
});

test('a document that names no agent is broken, naming the missing agent', () => {
  const w = world();
  projectFile(w, 'none', 'description: d\n');
  projectFile(w, 'blank', 'agent: ""\n');
  const found = findPipelines({ config: w.config, cwd: w.proj, personDir: w.personDir });
  expect(found.pipelines.map((p) => [p.name, p.broken])).toEqual([
    ['blank', 'agent not found: the document names no agent'],
    ['none', 'agent not found: the document names no agent'],
  ]);
});

test('a broken entry still names the agent the document wrote', () => {
  const w = world();
  projectFile(w, 'bad-args', 'agent: release-notes\nargs:\n  version:\n    type: date\n');
  projectFile(w, 'bad-key', 'agent: release-notes\nname: x\n');
  projectFile(w, 'bad-yaml', 'agent: release-notes\nagent: other\n');
  const found = findPipelines({ config: w.config, cwd: w.proj, personDir: w.personDir });
  expect(found.pipelines.map((p) => [p.name, p.agent, p.def === undefined])).toEqual([
    ['bad-args', 'release-notes', true],
    ['bad-key', 'release-notes', true],
    ['bad-yaml', undefined, true], // refused before the document is read
  ]);
});

test('a document that names no agent leaves the entry without one', () => {
  const w = world();
  projectFile(w, 'none', 'description: d\n');
  projectFile(w, 'blank', 'agent: "  "\n');
  projectFile(w, 'not-text', 'agent: 7\n');
  const found = findPipelines({ config: w.config, cwd: w.proj, personDir: w.personDir });
  expect(found.pipelines.map((p) => [p.name, 'agent' in p, p.broken])).toEqual([
    ['blank', false, 'agent not found: the document names no agent'],
    ['none', false, 'agent not found: the document names no agent'],
    ['not-text', false, 'agent not found: the document names no agent'],
  ]);
});

test('args that is not a mapping of specs is broken, naming the key', () => {
  const w = world();
  projectFile(w, 'list', 'agent: a\nargs:\n  - one\n');
  projectFile(w, 'scalar', 'agent: a\nargs:\n  version: 1\n');
  projectFile(w, 'unknown', 'agent: a\nargs:\n  version:\n    type: string\n    requried: true\n');
  projectFile(w, 'notype', 'agent: a\nargs:\n  version:\n    required: true\n');
  projectFile(w, 'badtype', 'agent: a\nargs:\n  version:\n    type: date\n');
  projectFile(w, 'badrequired', 'agent: a\nargs:\n  version:\n    type: string\n    required: yes-please\n');
  const found = findPipelines({ config: w.config, cwd: w.proj, personDir: w.personDir });
  expect(found.pipelines.map((p) => [p.name, p.broken])).toEqual([
    ['badrequired', 'args.version.required is not true or false'],
    ['badtype', 'args.version.type is not string, number or boolean'],
    ['list', '"args" is not a mapping of argument specs'],
    ['notype', 'args.version.type is not string, number or boolean'],
    ['scalar', 'args.version is not an argument spec'],
    ['unknown', 'unknown key "args.version.requried"'],
  ]);
});

test('a pattern that does not compile marks the definition broken', () => {
  const w = world();
  const file = projectFile(w, 'bad-pattern', 'agent: a\nargs:\n  version:\n    type: string\n    pattern: "("\n');
  projectFile(w, 'good', 'agent: a\nargs:\n  version:\n    type: string\n    pattern: "^[0-9]+$"\n');
  const found = findPipelines({ config: w.config, cwd: w.proj, personDir: w.personDir });
  expect(found.pipelines.map((p) => [p.name, p.def ? 'ok' : p.broken])).toEqual([
    ['bad-pattern', 'args.version: pattern «(» does not compile'],
    ['good', 'ok'],
  ]);
  expect(found.pipelines[0]!.agent).toBe('a');
  expect(found.errors).toEqual([{ path: file, message: 'args.version: pattern «(» does not compile' }]);
});

test('an enum on a non-string argument marks it broken', () => {
  const w = world();
  projectFile(w, 'bad-enum', 'agent: a\nargs:\n  count:\n    type: number\n    enum:\n      - one\n');
  projectFile(w, 'bad-default', 'agent: a\nargs:\n  count:\n    type: number\n    default: many\n');
  const found = findPipelines({ config: w.config, cwd: w.proj, personDir: w.personDir });
  expect(found.pipelines.map((p) => [p.name, p.broken])).toEqual([
    ['bad-default', 'args.count: default «many» is not a number'],
    ['bad-enum', 'args.count: an enum belongs to a string argument — the type is number'],
  ]);
  expect(found.errors.map((e) => e.message)).toEqual([
    'args.count: default «many» is not a number',
    'args.count: an enum belongs to a string argument — the type is number',
  ]);
});

test('disabled reads as a boolean and seed as free text that is never an argument', () => {
  const w = world();
  projectFile(w, 'off', 'agent: a\ndisabled: true\nseed: start from the draft\n');
  projectFile(w, 'badDisabled', 'agent: a\ndisabled: 1\n');
  projectFile(w, 'badSeed', 'agent: a\nseed: 3\n');
  projectFile(w, 'badDescription', 'agent: a\ndescription: 7\n');
  const found = findPipelines({ config: w.config, cwd: w.proj, personDir: w.personDir });
  const at = (name: string) => found.pipelines.find((p) => p.name === name)!;
  expect(at('off').def).toMatchObject({ disabled: true, seed: 'start from the draft', args: {} });
  expect(at('badDisabled').broken).toBe('disabled is not true or false');
  expect(at('badSeed').broken).toBe('seed is not text');
  expect(at('badDescription').broken).toBe('description is not text');
});

test('the files are read at each call: an edit between two calls is seen by the second', () => {
  const w = world();
  const file = projectFile(w, 'live', doc('first'));
  const call = () => findPipelines({ config: w.config, cwd: w.proj, personDir: w.personDir });
  expect(call().pipelines[0]!.def!.agent).toBe('first');
  fs.writeFileSync(file, doc('second'));
  expect(call().pipelines[0]!.def!.agent).toBe('second');
  fs.unlinkSync(file);
  expect(call().pipelines).toEqual([]);
});

test('a person definition written by writePersonPipeline reads back as written', () => {
  const name = 'fa-written';
  const file = path.join(hostStateDir(), 'pipelines', `${name}.yaml`);
  try {
    writePersonPipeline(name, {
      agent: 'release-notes',
      args: {
        version: { type: 'string', required: true, pattern: '^[0-9]+[.][0-9]+$', description: 'Release version' },
        channel: { type: 'string', required: false, default: 'stable', enum: ['stable', 'beta'] },
        count: { type: 'number', required: false, default: 2 },
      },
      allow: [],
      seed: 'start from the draft: "today"',
    });
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const found = findPipelines({ config: {}, cwd: null });
    expect(found.errors).toEqual([]);
    expect(found.pipelines.find((p) => p.name === name)!.def).toEqual({
      name,
      agent: 'release-notes',
      args: {
        version: { type: 'string', required: true, pattern: '^[0-9]+[.][0-9]+$', description: 'Release version' },
        channel: { type: 'string', required: false, default: 'stable', enum: ['stable', 'beta'] },
        count: { type: 'number', required: false, default: 2 },
      },
      allow: [],
      disabled: false,
      seed: 'start from the draft: "today"',
      origin: { kind: 'person', path: file },
    });
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test('writePersonPipeline refuses a name outside the pipeline grammar and a doc the reader refuses', () => {
  for (const bad of ['../x', 'a.b', 'has space', '']) {
    expect(() => writePersonPipeline(bad, { agent: 'a' })).toThrow('is not a pipeline name');
  }
  expect(() => writePersonPipeline('fa-bad', { agent: '' })).toThrow('names no agent');
  // A pattern that does not compile is a fault checkArgSpecs names: nothing is written.
  const file = path.join(hostStateDir(), 'pipelines', 'fa-bad.yaml');
  try {
    expect(() => writePersonPipeline('fa-bad', { agent: 'a', args: { n: { type: 'string', pattern: '[' } } })).toThrow('would not read');
    expect(fs.existsSync(file)).toBe(false);
  } finally {
    fs.rmSync(file, { force: true });
  }
});
