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
import { exportDest } from '../../assistant/export-command.ts';
import { appendJournal, exportMarkdown, readJournal, rowOf, type JournalEvent } from '../../assistant/journal.ts';
import { journalPath, subJournalPath } from '../../assistant/session-paths.ts';
import { loadSession } from '../../assistant/sessions.ts';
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
  // `~` is the home and only at the head of the path (`exportDest`, the rule the daemon
  // and the chat both resolve by) — pinned on the verb through the failure whose message
  // names the path it resolved: a directory that is not there writes nothing.
  expect(exportDest('/work', '~/x.md', 'sid')).toBe(path.join(os.homedir(), 'x.md'));
  expect(exportDest('/work', 'a/~/x.md', 'sid')).toBe(path.join('/work', 'a', '~', 'x.md'));
  const refused = await client.exportSession(sid, '~/fa-export-verbs-no-such-dir/x.md');
  expect(refused.ok).toBe('refused');
  if (refused.ok === 'refused') {
    expect(refused.error).toContain(path.join(os.homedir(), 'fa-export-verbs-no-such-dir', 'x.md'));
  }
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
