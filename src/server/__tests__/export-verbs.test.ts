// The `/export` verb on the daemon — the person's command, whole, where the machine's
// files are: the journal read, the fold of each subagent's journal where it began, and the
// write itself (0600, `wx`, never over) stand here. Every word the reply carries is the
// host's own (`src/assistant/export-command.ts`, one home with the chat's own flow).
// What is pinned here is the TUI's `/export` semantics byte for byte: the markdown is
// `exportMarkdown` over the session's journal (the fold's truths live in
// `journal.test.ts`), a session with no journal renders its rows through `rowOf` and says
// its beginning may be missing, the file is the person's alone, the path is the person's
// words (`~` the home) under the session's shell directory, and the note is the host's
// sentence with the path filled.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeRigs, conversationRig } from '../../__tests__/helpers/conversation.ts';
import { ScriptedModel } from '../../__tests__/helpers/scripted.ts';
import { createBrain, type Brain } from '../../assistant/brain.ts';
import type { Conversation } from '../../assistant/conversation.ts';
import { exportDest, writeExport } from '../../assistant/export-command.ts';
import { appendJournal, exportMarkdown, readJournal, rowOf, type JournalEvent } from '../../assistant/journal.ts';
import { journalPath, subJournalPath } from '../../assistant/session-paths.ts';
import { loadSession, projectHome } from '../../assistant/sessions.ts';
import { sessionTitle } from '../../assistant/session-text.ts';
import { tildePath, setStartDirForTests } from '../../assistant/shell.ts';
import { LocalBrainClient } from '../local.ts';

const brains: Brain[] = [];
afterEach(() => {
  for (const b of brains.splice(0)) b.closeAll('exit');
  closeRigs();
});

// A brain on the rig's host — its scripted model, its config and services, its own
// sessions directory — and the client the face would drive it through, over one fresh
// conversation. The conversation's shell starts in the rig's root, as a chat's starts in
// its first root.
function clientOn(model: ScriptedModel) {
  const rig = conversationRig(model);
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

// The journal fixture's own shapes, the ones `journal.test.ts` folds through
// `exportMarkdown`: a subagent's two-line presence in its parent's journal and the
// journal that presence names.
const sub = (label: string, id: string, event: 'start' | 'end'): Record<string, unknown> =>
  ({ t: 'subagent', label, by: 'person', event, id, ...(event === 'end' ? { outcome: 'answer' } : {}) });
const childFile = (label: string, id: string, parent: string, ...rest: JournalEvent[]): JournalEvent[] => [
  { t: 'start', id, parent, root: parent, label, by: 'person' } as JournalEvent,
  { t: 'row', role: 'user', text: `task of ${label}` } as JournalEvent,
  ...rest,
  { t: 'answer', text: `answer of ${label}` } as JournalEvent,
  { t: 'end', ms: 1 } as JournalEvent,
];
const dirOf = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fa-export-verbs-'));

test("the deed is the journal's: the markdown is `exportMarkdown` over the session's journal, each subagent folded where it began — and deeper than sixteen it says so", async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'an answer' }]);
  const { rig, client, conv, id } = clientOn(model);
  await client.send(id, 'the question');
  await rig.until(() => !!conv.sessionId && !conv.busy);
  const sid = conv.sessionId!;
  await client.close(id, 'park');
  const home = conv.homes.get(sid)!;
  const root = journalPath(home, sid);
  // A real journal fixture on the session's own files: a subagent's journal where its
  // start line is, and a chain of them deeper than the fold's sixteen.
  const CHILD = '2026-10-11T09-00-01-aaaa';
  appendJournal(root, sub('alpha', CHILD, 'start') as JournalEvent);
  for (const ev of childFile('alpha', CHILD, sid, { t: 'call', name: 'datetime', args: {}, outcome: 'ok', result: 'noon' } as JournalEvent)) {
    appendJournal(subJournalPath(home, sid, CHILD), ev);
  }
  appendJournal(root, sub('alpha', CHILD, 'end') as JournalEvent);
  const ids = Array.from({ length: 20 }, (_, i) => `2026-10-11T09-00-02-${i.toString(16).padStart(4, '0')}`);
  appendJournal(root, sub('n0', ids[0]!, 'start') as JournalEvent);
  for (let i = 0; i < ids.length; i++) {
    for (const ev of childFile(`n${i}`, ids[i]!, sid, ...(i + 1 < ids.length ? [sub(`n${i + 1}`, ids[i + 1]!, 'start') as JournalEvent] : []))) {
      appendJournal(subJournalPath(home, sid, ids[i]!), ev);
    }
  }
  const dest = path.join(dirOf(), 'out.md');
  const got = await client.exportSession(sid, dest);
  expect(got).toEqual({ ok: true, note: `Exported this session to ${tildePath(dest)}` });
  const saved = loadSession(home, sid)!;
  const rows = (saved.messages as Record<string, unknown>[]).filter((m) => m.role !== 'system');
  const title = saved.title || sessionTitle(rows);
  const events = readJournal(root)!;
  const md = fs.readFileSync(dest, 'utf8');
  // The verb drives the SAME rendering — the journal fold, never a copy of it.
  expect(md).toBe(exportMarkdown(events, { title, id: sid, child: (cid) => readJournal(subJournalPath(home, sid, cid)) }));
  expect(md).toContain('<summary>alpha · finished</summary>');
  expect(md).toContain('task of alpha');
  expect(md).toContain('*its journal is nested too deep to show*');
});

test("a session with no journal renders its drawn rows through `rowOf` — and says its beginning may be missing", async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'an answer' }]);
  const { rig, client, conv, id } = clientOn(model);
  await client.send(id, 'the question');
  await rig.until(() => !!conv.sessionId && !conv.busy);
  const sid = conv.sessionId!;
  fs.rmSync(journalPath(conv.homes.get(sid)!, sid), { force: true });
  // The rows as the export finds them: whatever this conversation draws now.
  const rows = (conv.currentRows() as unknown as Record<string, unknown>[]).filter((m) => m.role !== 'system');
  const title = conv.title || sessionTitle(rows);
  const dest = path.join(dirOf(), 'rows.md');
  const got = await client.exportSession(sid, dest);
  expect(got).toEqual({ ok: true, note: `Exported this session to ${tildePath(dest)} — no journal yet, so from the rows this screen holds` });
  const md = fs.readFileSync(dest, 'utf8');
  expect(md).toBe(exportMarkdown(rows.map((m) => rowOf(m, conv.deps.viewRenderers())).filter((e): e is JournalEvent => e !== null), { title, id: sid, noJournal: true }));
  expect(md).toContain('beginning may be missing');
});

test("the person's own file: 0600, and never written over", async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'an answer' }]);
  const { rig, client, conv, id } = clientOn(model);
  await client.send(id, 'the question');
  await rig.until(() => !!conv.sessionId && !conv.busy);
  const sid = conv.sessionId!;
  const dest = path.join(dirOf(), 'once.md');
  expect(await client.exportSession(sid, dest)).toEqual({ ok: true, note: `Exported this session to ${tildePath(dest)}` });
  expect(fs.statSync(dest).mode & 0o777).toBe(0o600);
  const bytes = fs.readFileSync(dest, 'utf8');
  // A second write to the same destination refuses in the host's own words and leaves
  // the file's bytes exactly as they were.
  expect(await client.exportSession(sid, dest)).toEqual({ ok: 'refused', error: `/export: already exists, not overwritten — ${tildePath(dest)}` });
  expect(fs.readFileSync(dest, 'utf8')).toBe(bytes);
});

test("the path is the person's (`~` the home) and with none, the session's own name under the shell's directory", async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'an answer' }]);
  const { rig, client, conv, id } = clientOn(model);
  await client.send(id, 'the question');
  await rig.until(() => !!conv.sessionId && !conv.busy);
  const sid = conv.sessionId!;
  // No path: `session-<id>.md` where the session's shell is — the host's own rule.
  const named = path.join(rig.root, `session-${sid}.md`);
  expect(await client.exportSession(sid)).toEqual({ ok: true, note: `Exported this session to ${tildePath(named)}` });
  expect(fs.existsSync(named)).toBe(true);
});

// The path rule's two laws, pinned at the seam itself (`exportDest`, the rule the daemon
// and the chat both resolve by) against an INJECTED home — the expansion stands for the
// home the caller names, so no pin ever reaches the person's own:
test('`~` is the home the seam is handed, and only at the head of the path', () => {
  expect(exportDest('/work', '~/x.md', 'sid', '/home/x')).toBe(path.join('/home/x', 'x.md'));
  // The regex's other half: `~user` is a name like any other and stays under `here`.
  expect(exportDest('/work', '~user/x.md', 'sid', '/home/x')).toBe(path.join('/work', '~user', 'x.md'));
  expect(exportDest('/work', 'a/~/x.md', 'sid', '/home/x')).toBe(path.join('/work', 'a', '~', 'x.md'));
  expect(exportDest('/work', '', 'sid', '/home/x')).toBe(path.join('/work', 'session-sid.md'));
  expect(exportDest('/work', '  ', 'unsaved', '/home/x')).toBe(path.join('/work', 'session-unsaved.md'));
});

test('a refusal is the failing thing\'s own words, and nothing is claimed', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'an answer' }]);
  const { rig, client, conv, id } = clientOn(model);
  // Nothing has been said: there is nothing the document could hold.
  const fresh = await client.newSession();
  expect(await client.exportSession(fresh.id)).toEqual({ ok: 'refused', error: '/export: nothing to export yet — nothing has been said in this session' });
  await client.send(id, 'the question');
  await rig.until(() => !!conv.sessionId && !conv.busy);
  const sid = conv.sessionId!;
  // A directory that is not there: the OS error's own message — never a claim written.
  const missing = await client.exportSession(sid, path.join(dirOf(), 'no-such', 'x.md'));
  expect(missing.ok).toBe('refused');
  if (missing.ok === 'refused') {
    expect(missing.error.startsWith('/export: ENOENT')).toBe(true);
    expect(missing.error).toContain('x.md');
  }
  // A session the daemon's universe holds no file for names itself in the family's voice.
  expect(await client.exportSession('2026-10-11T09-00-09-zzzz')).toEqual({ ok: 'refused', error: 'exportSession: no session 2026-10-11T09-00-09-zzzz' });
});

test("a live export says where it went as the chat says it: one drawn row and one journal line, its text the reply's own", async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'an answer' }]);
  const { rig, client, conv, id } = clientOn(model);
  await client.send(id, 'the question');
  await rig.until(() => !!conv.sessionId && !conv.busy);
  const sid = conv.sessionId!;
  const home = conv.homes.get(sid)!;
  const say = (note: string) => {
    // Drawn AND journaled — `pushNote`'s own two shapes — and each carrying the reply's
    // words verbatim, never a second wording of them.
    const rows = conv.currentRows() as unknown as Record<string, unknown>[];
    expect(rows.filter((m) => m.role === 'note' && m.content === note)).toHaveLength(1);
    const lines = readJournal(journalPath(home, sid))!;
    expect(lines.filter((e) => e.t === 'row' && e.role === 'note' && e.text === note)).toHaveLength(1);
  };
  // The journal fill: the success sentence with the path filled.
  const dest = path.join(dirOf(), 'said.md');
  const got = await client.exportSession(sid, dest);
  expect(got).toEqual({ ok: true, note: `Exported this session to ${tildePath(dest)}` });
  say(got.ok === true ? got.note : '');
  // The rows fill, and its own sentence through the same seam.
  fs.rmSync(journalPath(home, sid), { force: true });
  const dest2 = path.join(dirOf(), 'said2.md');
  const got2 = await client.exportSession(sid, dest2);
  expect(got2).toEqual({ ok: true, note: `Exported this session to ${tildePath(dest2)} — no journal yet, so from the rows this screen holds` });
  say(got2.ok === true ? got2.note : '');
  // A refusal claims nothing on screen and in the journal — its words are the reply's
  // alone (the chat's error line, the face's own refusal row).
  const before = (conv.currentRows() as unknown as Record<string, unknown>[]).length;
  const journaled = (readJournal(journalPath(home, sid)) ?? []).filter((e) => e.t === 'row' && e.role === 'note').length;
  expect(await client.exportSession(sid, dest)).toEqual({ ok: 'refused', error: `/export: already exists, not overwritten — ${tildePath(dest)}` });
  expect((conv.currentRows() as unknown as Record<string, unknown>[]).length).toBe(before);
  expect((readJournal(journalPath(home, sid)) ?? []).filter((e) => e.t === 'row' && e.role === 'note').length).toBe(journaled);
});

test('the export seam reaches the filesystem and never a shell', async () => {
  // A command-shaped path is a NAME and nothing else: the file is written exactly as
  // spelled, and no marker such a word names ever appears beside it.
  const model = new ScriptedModel();
  model.script([{ text: 'an answer' }]);
  const { rig, client, conv, id } = clientOn(model);
  await client.send(id, 'the question');
  await rig.until(() => !!conv.sessionId && !conv.busy);
  const sid = conv.sessionId!;
  const pwn = path.join(rig.root, '$(touch_pwned)');
  expect(await client.exportSession(sid, '$(touch_pwned)')).toEqual({ ok: true, note: `Exported this session to ${tildePath(pwn)}` });
  expect(fs.existsSync(pwn)).toBe(true);
  expect(fs.existsSync(path.join(rig.root, 'pwned'))).toBe(false);
  expect(fs.existsSync(path.join(rig.root, 'touch_pwned'))).toBe(false);
  // A source pin beside the behaviour: the destination rule is `path.resolve` over the
  // home the seam is handed and the write is `fs.writeFileSync` — the seam's body reaches
  // only fs, os and path beside the pure render and the pure `tildePath` it calls. The
  // daemon's own resolution runs those same seams, inside the invocation.
  const dest = Function.prototype.toString.call(exportDest);
  expect(dest).toContain('path.resolve');
  expect(dest).toContain('os.homedir');
  const write = Function.prototype.toString.call(writeExport);
  expect(write).toContain('fs.writeFileSync');
  expect(write).not.toMatch(/runShell|Bun\.spawn|spawnSync|execSync|child_process/);
  const source = fs.readFileSync(new URL('../../assistant/export-command.ts', import.meta.url), 'utf8');
  const imported = [...source.matchAll(/from '([^']+)'/g)].map((m) => m[1]!).sort();
  expect(imported).toEqual(['./journal.js', './shell.js', './views.js', 'node:fs', 'node:os', 'node:path']);
  expect(source).not.toMatch(/runShell|Bun\.spawn|spawnSync|execSync|child_process/);
  const verb = Function.prototype.toString.call(LocalBrainClient.prototype.exportSession);
  expect(verb).toContain('exportDest(');
  expect(verb).toContain('writeExport(');
  expect(verb).toContain('exportDoc(');
  expect(verb).not.toMatch(/runShell|Bun\.spawn|spawnSync|execSync|child_process/);
});

test("a session the picker moves is found where it is, and every refusal of an id keeps the family's words", async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'an answer' }]);
  const { rig, brain, client, conv, id } = clientOn(model);
  await client.send(id, 'the question');
  await rig.until(() => !!conv.sessionId && !conv.busy);
  const sid = conv.sessionId!;
  const home = conv.homes.get(sid)!;
  await client.close(id, 'park');
  // The picker's `^p`: the session's whole record moves to another project's mirror.
  const dest = path.join(rig.root, 'project-b');
  fs.mkdirSync(dest, { recursive: true });
  expect(await client.moveToProject(sid, dest)).toEqual({ ok: true });
  const moved = projectHome(rig.sessionsDir!, dest);
  expect(fs.existsSync(journalPath(moved, sid))).toBe(true);
  expect(fs.existsSync(journalPath(home, sid))).toBe(false);
  // Found WHERE IT IS: the paths are resolved at the call — `local.ts` reads the journal
  // where the session lies now, never where it was remembered.
  const out = path.join(dirOf(), 'moved.md');
  expect(await client.exportSession(sid, out)).toEqual({ ok: true, note: `Exported this session to ${tildePath(out)}` });
  const saved = loadSession(moved, sid)!;
  const rows = (saved.messages as Record<string, unknown>[]).filter((m) => m.role !== 'system');
  expect(fs.readFileSync(out, 'utf8')).toBe(exportMarkdown(readJournal(journalPath(moved, sid))!, {
    title: saved.title || sessionTitle(rows),
    id: sid,
    child: (cid) => readJournal(subJournalPath(moved, sid, cid)),
  }));
  // And a refusal is the family's own shape whatever `target(id)` answers: a
  // session-shaped id no file names, and an id that names a live conversation that is
  // not a session.
  expect(await client.exportSession('2026-10-11T09-00-09-abcd')).toEqual({ ok: 'refused', error: 'exportSession: no session 2026-10-11T09-00-09-abcd' });
  const task = brain.registry.fresh({ kind: 'task', policy: { kind: 'ask' } });
  expect(await client.exportSession(task.key)).toEqual({ ok: 'refused', error: `exportSession: ${task.key} is not a session` });
});
