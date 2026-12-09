// The chat field's completion: a `/command` and its argument, and a path in shell
// mode. Pure — the directory listing is injected, so nothing here reads the machine
// but the one test that lists a temp directory of its own.
import { expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cdChatTarget, realOf } from '../../assistant/shell';
import { lineTab, lineView, type TabWalk } from '../commandline';
import { completePath, completeSlash, listDirectory, type PathDeps } from '../fieldcomplete';

type Entry = { name: string; dir: boolean; link?: boolean };
const tree: Record<string, Entry[]> = {
  '/w': [
    { name: 'snake-project', dir: true }, { name: 'sandbox', dir: true }, { name: 'README.md', dir: false },
    { name: '.git', dir: true }, { name: 'a b.txt', dir: false }, { name: 'out', dir: true, link: true },
  ],
  '/w/snake-project': [{ name: 'src', dir: true }],
  '/home/me': [{ name: 'proj', dir: true }],
};
// `out` is a link that leads out of the root.
const deps: PathDeps = { cwd: '/w', roots: ['/w'], home: '/home/me', list: (d) => tree[d] ?? null, real: (p) => (p === '/w/out' ? '/elsewhere/out' : p) };

// ─── the directories this session has been in (`/cd`'s recents) ────────────────

const rtree: Record<string, Entry[]> = {
  '/home/me': [{ name: 'proj', dir: true }, { name: 'notes', dir: true }],
  '/home/me/notes': [],
};
const rdeps: PathDeps = {
  cwd: '/home/me', roots: ['/home/me'], home: '/home/me',
  list: (d) => rtree[d] ?? null, real: (p) => p, dirsOnly: true,
  recent: ['/home/me/Developer/flow-assist', '/home/me/notes', '/home/me/a b', '/home/me/notes', '/elsewhere/tmp'],
};

test('/cd offers the recents before the listing, newest first, ~ for home', () => {
  // `notes/` is not listed twice: the walk's `~/notes` is that directory.
  expect(completePath('/cd ', rdeps).candidates).toEqual(['~/Developer/flow-assist', '~/notes', '~/a\\ b', 'proj/']);
});

test('a word finds a recent by its tail, by its ~-form or by its path', () => {
  expect(completePath('/cd flow', rdeps).candidates).toEqual(['~/Developer/flow-assist']); // the basename rule
  expect(completePath('/cd ~/De', rdeps).candidates).toEqual(['~/Developer/flow-assist']); // the ~-form prefix
  expect(completePath('/cd /home/me/no', rdeps).candidates).toEqual(['~/notes']); // the absolute prefix
  // A recent outside the roots is not offered, and one directory is offered once.
  expect(completePath('/cd ', rdeps).candidates!).not.toContain('/elsewhere/tmp');
  const all = completePath('/cd ', rdeps).candidates!;
  expect(all).toEqual([...new Set(all)]);
});

test('an escaped recent round-trips through /cd’s own resolution', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-rec-')));
  fs.mkdirSync(path.join(root, 'a b'));
  const taken = completePath('/cd ', { ...rdeps, cwd: root, roots: [root], list: () => null, real: (p) => p, recent: [path.join(root, 'a b')] }).candidates[0]!;
  expect(taken).toContain('\\ b');
  expect(cdChatTarget({ shell: { roots: [root] } }, taken, root)).toBe(path.join(root, 'a b'));
});

test('a word for a walk inside the roots offers it — even while the dirname typed so far is not', () => {
  const d = { ...rdeps, cwd: '/home/me/work', roots: ['/home/me/work'], list: () => null, real: (p: string) => p, recent: ['/home/me/work/sub'] };
  expect(completePath('/cd ~/wor', d).candidates).toEqual(['~/work/sub']);
  expect(completePath('/cd /home/me/wor', d).candidates).toEqual(['~/work/sub']);
});

test('the ~-form matches past an escaped space', () => {
  const d = { ...rdeps, recent: ['/home/me/my project/src'] };
  expect(completePath('/cd ~/my\\ pro', d).candidates).toEqual(['~/my\\ project/src']);
});

test('one directory, one row — whatever spelling the listing joins it under', () => {
  const d: PathDeps = {
    cwd: '/w', roots: ['/real'], home: '/home/me', dirsOnly: true, recent: ['/real/w/y'],
    list: (dir) => (dir === '/w' ? [{ name: 'y', dir: true }] : null),
    real: (p) => (p === '/w' ? '/real/w' : p),
  };
  expect(completePath('/cd ', d).candidates).toEqual(['/real/w/y']);
});

test('~ shortens at a directory boundary, never at a bare prefix', () => {
  const d = { ...rdeps, home: '/data/me', cwd: '/data/melbourne', roots: ['/data'], list: () => null, real: (p: string) => p, recent: ['/data/melbourne/notes'] };
  expect(completePath('/cd ', d).candidates).toEqual(['/data/melbourne/notes']);
});

test('a path completes the last word, relative to the shell directory; a directory gets a trailing slash', () => {
  const c = completePath('cd sn', deps);
  expect(c).toMatchObject({ head: 'sn', best: 'snake-project/', candidates: ['snake-project/'] });
  // Through the line: Tab takes it.
  expect(lineTab('cd sn', null, (t) => completePath(t, deps)).input).toBe('cd snake-project/');
  expect(lineView('cd sn', 5, null, (t) => completePath(t, deps)).ghost).toBe('ake-project/');
  // A file has no slash.
  expect(completePath('cat RE', deps).best).toBe('README.md');
});

test('several candidates: sorted, the first offered, the rest listed; a typed prefix narrows them', () => {
  expect(completePath('ls s', deps).candidates).toEqual(['sandbox/', 'snake-project/']);
  expect(completePath('ls sa', deps).candidates).toEqual(['sandbox/']);
  // A line ending in a space completes an EMPTY word: every visible entry.
  expect(completePath('cat ', deps).candidates).toEqual(['README.md', 'a\\ b.txt', 'sandbox/', 'snake-project/']);
});

test('hidden entries are offered only when the word starts with a dot', () => {
  expect(completePath('ls ', deps).candidates).not.toContain('.git/');
  expect(completePath('ls .', deps).candidates).toEqual(['.git/']);
});

test('a word with directories is completed at its last segment; ~ is the home directory', () => {
  expect(completePath('cat snake-project/s', deps).best).toBe('snake-project/src/');
  expect(completePath('ls ~/pr', { ...deps, roots: [] }).best).toBe('~/proj/');
});

test('nothing outside the roots is offered — a parent, or a link that leads out', () => {
  // `out` is inside `/w` by name and outside it by real path.
  expect(completePath('ls o', deps).candidates).toEqual([]);
  expect(completePath('ls ', deps).candidates).not.toContain('out/');
  // The parent directory is outside the root: no entries of it.
  expect(completePath('ls ../', { ...deps, list: () => [{ name: 'x', dir: true }] }).candidates).toEqual([]);
  // With no roots configured, anywhere goes.
  expect(completePath('ls o', { ...deps, roots: [] }).candidates).toEqual(['out/']);
});

test('a name with a space is escaped, and the escaped word is read as one word', () => {
  expect(completePath('cat a', deps).best).toBe('a\\ b.txt');
  expect(completePath('cat a\\ b', deps)).toMatchObject({ head: 'a\\ b', best: 'a\\ b.txt' });
});

test('dirsOnly (/cd\'s own completion) offers directories and never a file', () => {
  expect(completePath('', { ...deps, dirsOnly: true }).candidates).toEqual(['sandbox/', 'snake-project/']);
  expect(completePath('R', { ...deps, dirsOnly: true }).candidates).toEqual([]);
});

test('a directory that cannot be listed offers nothing', () => {
  expect(completePath('ls nowhere/', deps).candidates).toEqual([]);
});

test('a second Tab after a unique directory walks into it', () => {
  const complete = (t: string) => completePath(t, deps);
  let input = 'cd sn';
  let walk: TabWalk | null = null;
  ({ input, walk } = lineTab(input, walk, complete));
  expect(input).toBe('cd snake-project/');
  ({ input, walk } = lineTab(input, walk, complete));
  expect(input).toBe('cd snake-project/src/');
});

test('listDirectory + realOf on a real directory: a symlink out of the root is not offered', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-complete-')));
  const elsewhere = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-complete-out-')));
  fs.mkdirSync(path.join(root, 'sub'));
  fs.writeFileSync(path.join(root, 'file.txt'), '');
  fs.symlinkSync(elsewhere, path.join(root, 'out'));
  fs.symlinkSync(path.join(root, 'sub'), path.join(root, 'inner'));
  const real: PathDeps = { cwd: root, roots: [root], list: listDirectory, real: realOf };
  // The link INTO the root is a directory (its target is), the link out is gone.
  expect(completePath('ls ', real).candidates).toEqual(['file.txt', 'inner/', 'sub/']);
  expect(listDirectory(root)).toEqual(expect.arrayContaining([{ name: 'out', dir: true, link: true }, { name: 'sub', dir: true, link: false }]));
  expect(listDirectory(path.join(root, 'file.txt'))).toBeNull();
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(elsewhere, { recursive: true, force: true });
});

const defs = [
  { name: 'compact' }, { name: 'context' }, { name: 'copy' }, { name: 'resume', values: () => [{ value: '1', label: 'hello there' }, { value: '2', label: 'fix the tests' }] },
  { name: 'notes', values: ['step', 'open'] }, { name: 'mode', values: ['panel', 'window', 'full'] },
];

test('a slash command completes by name, in the declared order; a bare slash lists them all', () => {
  expect(completeSlash('/co', defs)).toMatchObject({ head: 'co', best: 'compact', candidates: ['compact', 'context', 'copy'] });
  expect(completeSlash('/', defs).candidates).toEqual(defs.map((d) => d.name));
  // Not a command: nothing.
  expect(completeSlash('hello', defs).candidates).toEqual([]);
  expect(completeSlash('/zzz', defs).candidates).toEqual([]);
});

test('after the command its argument completes from the declared values; a prefix narrows them', () => {
  expect(completeSlash('/notes ', defs)).toMatchObject({ head: '', best: 'step', candidates: ['step', 'open'] });
  expect(completeSlash('/notes o', defs)).toMatchObject({ head: 'o', best: 'open', candidates: ['open'] });
  // The whole word typed: nothing is left to offer.
  expect(completeSlash('/notes step', defs)).toMatchObject({ head: 'step', best: 'step', candidates: ['step'] });
  // The values are the FIRST argument's; a second word gets nothing.
  expect(completeSlash('/notes step x', defs).candidates).toEqual([]);
  // A command with no values, or an unknown one, offers nothing for its argument.
  expect(completeSlash('/copy ', defs).candidates).toEqual([]);
  expect(completeSlash('/zzz ', defs).candidates).toEqual([]);
  // Through the line: `/notes ` + Tab → `/notes step`, and again → `/notes open`.
  const complete = (t: string) => completeSlash(t, defs);
  const first = lineTab('/notes ', null, complete);
  expect(first.input).toBe('/notes step');
  expect(lineTab(first.input, first.walk, complete).input).toBe('/notes open');
});

test('values from a function carry labels: the offered one is said beside the field, the others beside their word', () => {
  const complete = (t: string) => completeSlash(t, defs);
  const c = completeSlash('/resume ', defs);
  expect(c.candidates).toEqual(['1', '2']);
  expect(c.labels).toEqual({ '1': 'hello there', '2': 'fix the tests' });
  const v = lineView('/resume ', 8, null, complete);
  expect(v).toEqual({ caret: 8, ghost: '1', label: 'hello there', others: ['2 fix the tests'] });
  // Walking: the field holds `/resume 2`, and its label is said.
  const first = lineTab('/resume ', null, complete);
  const second = lineTab(first.input, first.walk, complete);
  expect(second.input).toBe('/resume 2');
  expect(lineView(second.input, second.input.length, second.walk, complete)).toEqual({ caret: 9, ghost: '', label: 'fix the tests', others: ['1 hello there'] });
  // A function that throws offers nothing.
  expect(completeSlash('/x ', [{ name: 'x', values: () => { throw new Error('no'); } }]).candidates).toEqual([]);
});

test('a /command that declares complete(words) completes its later words in the chat too', () => {
  const defs = [{ name: 'mcp', complete: (words: string[]) => (words.length === 0 ? ['restart', 'tools'] : words.length === 1 ? ['webstorm', 'safari'] : []) }];
  expect(completeSlash('/mcp ', defs)).toMatchObject({ head: '', best: 'restart', candidates: ['restart', 'tools'] });
  expect(completeSlash('/mcp tools w', defs)).toMatchObject({ head: 'w', best: 'webstorm', candidates: ['webstorm'] });
  expect(completeSlash('/mcp tools webstorm ', defs).candidates).toEqual([]);
});

test('a slash command is offered with its description; an argument value with its label', async () => {
  const { openList, newListState } = await import('../commandline');
  const described = [{ name: 'compact', description: 'fold it' }, { name: 'copy' }, ...defs.slice(3)];
  const rowsOf = (text: string) => openList(text, newListState(), (t) => completeSlash(t, described))!.rows;
  expect(rowsOf('/co')).toEqual([{ value: 'compact', name: 'compact', detail: 'fold it' }, { value: 'copy', name: 'copy', detail: '' }]);
  // `/resume`'s sessions carry their titles; an agent its description and mark.
  expect(rowsOf('/resume ')).toEqual([{ value: '1', name: '1', detail: 'hello there' }, { value: '2', name: '2', detail: 'fix the tests' }]);
  const agents = [{ name: 'subagent', complete: () => [{ value: '@a', label: 'does a · recorded' }, { value: '@b', label: 'does b · changed since recorded' }] }];
  expect(openList('/subagent @', newListState(), (t) => completeSlash(t, agents))!.rows).toEqual([
    { value: '@a', name: '@a', detail: 'does a · recorded' }, { value: '@b', name: '@b', detail: 'does b · changed since recorded' },
  ]);
});

test('a path is offered by name alone, a directory ending in a slash', async () => {
  const { openList, newListState } = await import('../commandline');
  const list = openList('ls s', newListState(), (t) => completePath(t, deps))!;
  expect(list.rows).toEqual([{ value: 'sandbox/', name: 'sandbox/', detail: '' }, { value: 'snake-project/', name: 'snake-project/', detail: '' }]);
});

test('a path row names the segment being chosen; the value stays the full path', async () => {
  const { openList, newListState } = await import('../commandline');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-rows-')));
  for (const d of ['ports/dpa', 'ports/frontend-packages']) fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.writeFileSync(path.join(root, 'ports', 'README.md'), '');
  const walk = path.join(root, 'work', 'deep');
  fs.mkdirSync(walk, { recursive: true });
  const real: PathDeps = { cwd: walk, roots: [], home: root, list: listDirectory, real: realOf };
  const rowsOf = (text: string, deps: PathDeps = real) => openList(text, newListState(), (t) => completePath(t, deps))!.rows;
  // A `/cd ../../ports/` listing: every row repeats none of the stem before it — it
  // names only the segment being chosen — and its value is the full path.
  expect(rowsOf('cd ../../ports/')).toEqual([
    { value: '../../ports/README.md', name: 'README.md', detail: '' },
    { value: '../../ports/dpa/', name: 'dpa/', detail: '' },
    { value: '../../ports/frontend-packages/', name: 'frontend-packages/', detail: '' },
  ]);
  // A take inserts the value whole — the display name never reaches the line.
  expect(lineTab('cd ../../ports/d', null, (t) => completePath(t, real)).input).toBe('cd ../../ports/dpa/');
  // One candidate left is one row of the panel, naming its segment like any row.
  expect(rowsOf('cat ../../ports/R')).toEqual([{ value: '../../ports/README.md', name: 'README.md', detail: '' }]);
  // And a candidate the word names with no directory before it names itself: the row's
  // display name equals its value.
  expect(rowsOf('cat R', { ...real, cwd: path.join(root, 'ports') })).toEqual([{ value: 'README.md', name: 'README.md', detail: '' }]);
  fs.rmSync(root, { recursive: true, force: true });
});

test('the hint beside the line names the segments too — walking, and after Esc', async () => {
  const { openList, newListState, listKey, lineViewWithList } = await import('../commandline');
  const complete = (t: string) => completePath(t, deps);
  // `ls /w/` lists four entries under the stem `/w/`; the hint names their segments.
  expect(lineView('ls /w/', 6, null, complete).others).toEqual(['a\\ b.txt', 'sandbox/', 'snake-project/']);
  // A walk keeps the hint on the candidates left, named the same way.
  const first = lineTab('ls /w/', null, complete);
  expect(first.input).toBe('ls /w/README.md');
  expect(lineView(first.input, first.input.length, first.walk, complete).others).toEqual(['a\\ b.txt', 'sandbox/', 'snake-project/']);
  // Esc closes the rows and keeps the hint — a Tab that rewrites the line is never
  // silent — still naming the segments.
  const st = newListState();
  expect(openList('ls /w/', st, complete)).not.toBeNull();
  listKey('ls /w/', st, { name: 'escape' }, complete);
  const shut = lineViewWithList('ls /w/', 6, null, st, complete);
  expect(shut.list).toBeNull();
  expect(shut.view.others).toEqual(['a\\ b.txt', 'sandbox/', 'snake-project/']);
});

test('a fully-typed argument holds its only value: no list, while one left to complete is one row', async () => {
  const { openList, newListState } = await import('../commandline');
  // `/notes step` holds its only value — nothing to choose — while `/notes o` has one
  // left to complete and offers it as a row.
  expect(openList('/notes step', newListState(), (t) => completeSlash(t, defs))).toBeNull();
  expect(openList('/notes o', newListState(), (t) => completeSlash(t, defs))).toMatchObject({ total: 1, selected: 'open', ghost: 'pen' });
  // The same at a path: the name the line already holds in full is no list.
  expect(openList('cat README.md', newListState(), (t) => completePath(t, deps))).toBeNull();
  expect(openList('cat RE', newListState(), (t) => completePath(t, deps))).toMatchObject({ total: 1, selected: 'README.md' });
});
