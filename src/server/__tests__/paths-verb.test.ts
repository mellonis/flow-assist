// The path word's listing seam: the read-only verb the `/cd` and shell-mode completers
// ask a directory of the daemon with. The semantics live in their own home
// (src/config/__tests__/fieldcomplete.test.ts, the completer over an injected tree); what
// is pinned here is the VERB over them — the daemon wiring that runs the chat field's own
// completer against the conversation's CURRENT shell directory, and every hostile word at
// the door. A word is a name to look up: nothing here reaches a shell, and nothing outside
// `shell.roots` is offered whatever the word asks for.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeRigs, conversationRig } from '../../__tests__/helpers/conversation.ts';
import { ScriptedModel } from '../../__tests__/helpers/scripted.ts';
import { createBrain, type Brain } from '../../assistant/brain.ts';
import type { Conversation } from '../../assistant/conversation.ts';
import { setStartDirForTests } from '../../assistant/shell.ts';
import { LocalBrainClient } from '../local.ts';
import type { PathCompleteOutcome } from '../protocol.ts';

const brains: Brain[] = [];
// The directories a test made of its own (an alternative root, the world outside the
// roots): removed with the rigs in `closeRigs`.
const dirs: string[] = [];
afterEach(() => {
  for (const b of brains.splice(0)) b.closeAll('exit');
  closeRigs();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const mkDir = (prefix: string): string => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  dirs.push(d);
  return d;
};

// The ok answer of a call: the refusals are pinned in their own words where the wall is,
// so a refused call fails here saying why instead of offering words.
const okList = async (call: Promise<PathCompleteOutcome>): Promise<Extract<PathCompleteOutcome, { ok: true }>> => {
  const got = await call;
  if (got.ok !== true) throw new Error(got.error);
  return got;
};

// A brain on the rig's host — its scripted model, its config and services, its own
// sessions directory — and the door the daemon answers the wire through (the hub `serve`
// builds, src/server/daemon.ts). The conversation's shell starts in the rig's root, as
// bootApp starts the chat's in its first root.
function clientOn(model: ScriptedModel, opts: Parameters<typeof conversationRig>[1] = {}) {
  const rig = conversationRig(model, opts);
  const brain = createBrain({
    config: () => rig.config,
    services: () => rig.services as unknown as Record<string, unknown>,
    notify: () => {},
    sessionsDir: () => rig.sessionsDir,
    canAsk: true,
    exitHook: false,
  });
  brains.push(brain);
  const client = new LocalBrainClient(brain);
  setStartDirForTests(rig.root);
  let conv: Conversation;
  try { conv = brain.registry.fresh({ kind: 'session', policy: { kind: 'ask' } }); } finally { setStartDirForTests(null); }
  const [info] = client.snapshot().conversations;
  return { rig, brain, client, conv, id: info!.id };
}

// The tree every word walks, under the rig's root: a directory with a nested listing and
// a file, a hidden entry, a name with a space (the field escapes it), a sort fight that
// only the C order answers, and a link whose real path leaves the roots — with a file of
// its own out there, so a leak would show.
function tree(root: string, outside: string): void {
  fs.mkdirSync(path.join(root, 'proj', 'src'), { recursive: true });
  fs.mkdirSync(path.join(root, 'proj', 'order'), { recursive: true });
  fs.writeFileSync(path.join(root, 'proj', 'README.md'), '');
  for (const name of ['B.txt', 'C', 'a.txt', 'a2']) fs.writeFileSync(path.join(root, 'proj', 'order', name), '');
  fs.mkdirSync(path.join(root, '.hidden'), { recursive: true });
  fs.writeFileSync(path.join(root, 'a b.txt'), '');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'not yours');
  fs.symlinkSync(outside, path.join(root, 'out'));
}

test('the reply is the completer\'s own words and the directory they are relative to', async () => {
  const outside = mkDir('fa-paths-out-');
  const model = new ScriptedModel();
  const { rig, client, id } = clientOn(model);
  tree(rig.root, outside);
  // The word's own spelling: a directory carries its trailing `/`, a name's space is
  // escaped the way the field spells it, and the row name beside each value is the
  // segment being chosen.
  expect(await client.completePath(id, 'p')).toEqual({ ok: true, candidates: ['proj/'], names: { 'proj/': 'proj/' }, cwd: rig.root });
  expect(await client.completePath(id, 'a')).toEqual({ ok: true, candidates: ['a\\ b.txt'], names: { 'a\\ b.txt': 'a\\ b.txt' }, cwd: rig.root });
  // An empty word — a line that ends in a space — lists every visible entry.
  expect((await okList(client.completePath(id, ''))).candidates).toEqual(['a\\ b.txt', 'proj/']);
  // `/cd`'s own offer: directories only, a file is never where it goes.
  expect((await okList(client.completePath(id, '', true))).candidates).toEqual(['proj/']);
  // A conversation this brain has none of is refused in the verb's own words.
  expect(await client.completePath('nobody', '')).toEqual({ ok: 'refused', error: 'completePath: no live conversation nobody' });
});

test('the word is answered against the conversation\'s own shell directory', async () => {
  const outside = mkDir('fa-paths-out-');
  const model = new ScriptedModel();
  const { rig, client, id } = clientOn(model);
  tree(rig.root, outside);
  // The default: where the shell starts — the start directory inside the roots
  // (`shellCwd`'s rule), which here is the rig's root.
  expect((await okList(client.completePath(id, ''))).cwd).toBe(rig.root);
  // The CURRENT directory: the one `setCwd` moves, nothing else settles it.
  expect(await client.setCwd(id, { kind: 'dir', dir: path.join(rig.root, 'proj') })).toEqual({ ok: true, cwd: path.join(rig.root, 'proj') });
  expect(await client.completePath(id, '')).toEqual({
    ok: true,
    candidates: ['README.md', 'order/', 'src/'],
    names: { 'README.md': 'README.md', 'order/': 'order/', 'src/': 'src/' },
    cwd: path.join(rig.root, 'proj'),
  });
  // And it is the CONVERSATION's: a second session answers at its own default whatever
  // the first one did to its own.
  const { id: second } = await client.newSession();
  expect((await okList(client.completePath(second, ''))).cwd).toBe(rig.root);
});

test('a shell directory that was never set is the default root', async () => {
  // The other half of `shellCwd`'s rule, named in the reply's `cwd`: with a start
  // directory outside the roots the default is the first configured root that is a
  // directory — the start directory is not where the person's work lives.
  const other = mkDir('fa-paths-root-');
  fs.mkdirSync(path.join(other, 'only'));
  fs.writeFileSync(path.join(other, 'only', 'note.md'), '');
  const model = new ScriptedModel();
  const { client, id } = clientOn(model, { shell: { roots: [other] } });
  const got = await client.completePath(id, 'o');
  expect(got).toEqual({ ok: true, candidates: ['only/'], names: { 'only/': 'only/' }, cwd: other });
});

test('a hidden entry is offered only to a word that starts with a dot, in the C order', async () => {
  const outside = mkDir('fa-paths-out-');
  const model = new ScriptedModel();
  const { rig, client, id } = clientOn(model);
  tree(rig.root, outside);
  expect((await okList(client.completePath(id, ''))).candidates).not.toContain('.hidden/');
  expect((await okList(client.completePath(id, '.'))).candidates).toEqual(['.hidden/']);
  // Plain code-unit order — `ls` in the C locale — whatever this machine sorts by.
  expect((await okList(client.completePath(id, 'proj/order/'))).candidates)
    .toEqual(['proj/order/B.txt', 'proj/order/C', 'proj/order/a.txt', 'proj/order/a2']);
});

test('a hostile word reads no listing outside the roots', async () => {
  const outside = mkDir('fa-paths-out-');
  const model = new ScriptedModel();
  const { rig, client, id } = clientOn(model);
  tree(rig.root, outside);
  // The roots wall (`allowed`, over the real path): a word that walks out of them —
  // upwards, or absolute out there — offers nothing at all.
  expect(await client.completePath(id, '../../etc/')).toEqual({ ok: true, candidates: [], names: {}, cwd: rig.root });
  expect(await client.completePath(id, '/etc/pa')).toEqual({ ok: true, candidates: [], names: {}, cwd: rig.root });
  // And a link whose real path leaves the roots is never offered, nor is anything of the
  // directory it leads to listed through it.
  expect((await okList(client.completePath(id, ''))).candidates).not.toContain('out/');
  expect(await client.completePath(id, 'out/')).toEqual({ ok: true, candidates: [], names: {}, cwd: rig.root });
  expect(await client.completePath(id, 'out/sec')).toEqual({ ok: true, candidates: [], names: {}, cwd: rig.root });
});

test('a word that is not a path is refused at the door, and the escape keeps it one word', async () => {
  const outside = mkDir('fa-paths-out-');
  const model = new ScriptedModel();
  const { rig, client, id } = clientOn(model);
  tree(rig.root, outside);
  // A value that could read as a flag is never a value (the host's own refusal words).
  expect(await client.completePath(id, '-rf')).toEqual({ ok: 'refused', error: 'completePath: a value is required, not another flag (met "-rf")' });
  // Two words are a line, not the word the seam takes; the only shape a command could
  // ever take is refused here, before any listing — the verb runs no shell.
  expect(await client.completePath(id, 'a b')).toEqual({ ok: 'refused', error: 'completePath: the word is one word — a name\'s space is written "a\\ b"' });
  // A command-shaped word is a NAME to look up and nothing else: the narrowed listing
  // (empty — no such entry), and never the marker such a word names.
  expect(await client.completePath(id, '$(touch_pwned)')).toEqual({ ok: true, candidates: [], names: {}, cwd: rig.root });
  expect(fs.existsSync(path.join(rig.root, 'pwned'))).toBe(false);
  // The escape is the field's own: one word still, and it completes.
  expect((await okList(client.completePath(id, 'a\\ b'))).candidates).toEqual(['a\\ b.txt']);
});

test('~ is the home directory, never a name spelled in the word', async () => {
  const outside = mkDir('fa-paths-out-');
  const model = new ScriptedModel();
  const { rig, client, id } = clientOn(model);
  tree(rig.root, outside);
  // A `~` at the word's start is the home — outside these roots, so the wall answers
  // nothing — while the very same name spelled without it is the literal `~` directory
  // listed under the shell's directory.
  const where = path.join(rig.root, 'homey');
  fs.mkdirSync(path.join(where, '~', 'sub'), { recursive: true });
  await client.setCwd(id, { kind: 'dir', dir: where });
  expect(await client.completePath(id, '~/su')).toEqual({ ok: true, candidates: [], names: {}, cwd: where });
  expect((await okList(client.completePath(id, './~/su'))).candidates).toEqual(['./~/sub/']);
});

test('the seam reaches the filesystem and never a shell', () => {
  // A source pin beside the behaviour: the listing is `listDirectory` and the wall
  // `realOf` — pure fs — so no process stands between the word and the reply, whatever
  // the word spells.
  const body = Function.prototype.toString.call(LocalBrainClient.prototype.completePath);
  expect(body).toContain('listDirectory');
  expect(body).toContain('realOf');
  expect(body).not.toMatch(/runShell|Bun\.spawn|spawnSync|execSync/);
});
