import { expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Conversation } from '../conversation.ts';
import { shellRoots } from '../shell.ts';
import { journalRowsTo, projectHere, snapshotSession } from '../conversation-session.ts';
import { readJournal, appendJournal } from '../journal.ts';
import { SESSION_VERSION, journalPath, loadSession, newSessionId, projectHome, saveSession, sessionFingerprint, type Session } from '../sessions.ts';
import { systemPromptOf } from '../conversation-turn.ts';
import type { TodoItem } from '../plan.ts';
import { summaryBlock } from '../system-prompt.ts';
import { HANDOFF_NOTE } from '../compaction.js';
import type { ViewPort } from '../conversation-types.ts';
import { fakeDeps } from './conversation-deps.ts';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-cs-')));
const port = (over: Partial<ViewPort> = {}): ViewPort => ({ showsEnd: () => false, open: () => false, input: () => '', draft: () => 'half a thought', ...over });
const session = (over: Partial<Session> = {}): Session => {
  const now = new Date().toISOString();
  return { version: SESSION_VERSION, id: newSessionId(), title: 'kept', createdAt: now, updatedAt: now,
    messages: [{ role: 'user', content: 'hello' }, { role: 'assistant', content: 'hi', duration: 5 }],
    api: [{ role: 'user', content: 'hello' }, { role: 'assistant', content: 'hi' }],
    summary: '', plan: [], usage: null, prompts: ['hello'], draft: '', ...over };
};
const opened = (dir: string, s: Session, p = port()) => {
  const home = projectHome(dir, null);
  saveSession(home, s);
  const c = new Conversation(fakeDeps({ sessionsDir: () => dir }));
  c.attach(p);
  c.applySession(s, sessionFingerprint(home, s.id), home);
  return { c, home };
};

test("a session keeps each plan item's source", () => {
  const dir = tmp();
  const plan: TodoItem[] = [
    { id: 't1', text: 'count it', status: 'pending', source: 'the unread counter' },
    { id: 't2', text: 'old item', status: 'done' },
  ];
  const { c, home } = opened(dir, session({ plan }));
  // applySession hands the saved plan to Plan.load, which keeps the source.
  expect(c.plan.snapshot()).toEqual(plan);
  c.save();
  const saved = loadSession(home, c.sessionId)!;
  expect(saved.plan).toEqual(plan);
  // A later process opens the file: the source comes back with its item.
  const back = new Conversation(fakeDeps({ sessionsDir: () => dir }));
  back.applySession(saved, sessionFingerprint(home, saved.id), home);
  expect(back.plan.snapshot()).toEqual(plan);
  // A legacy item carries no source key, and load adds none.
  const old = opened(dir, session({ plan: [{ id: 't9', text: 'old item', status: 'done' }] }));
  expect(old.c.plan.snapshot()).toEqual([{ id: 't9', text: 'old item', status: 'done' }]);
});

test('promises ride a save and a load — closed records with their reason too', () => {
  const dir = tmp();
  const { c, home } = opened(dir, session());
  c.plan.exec({ action: 'add', items: [
    { text: 'count it', source: 'the unread counter' },
    { text: 'draw it', source: 'the count chip' },
  ] });
  c.plan.exec({ action: 'remove', id: 't1' });
  c.plan.exec({ action: 'remove', id: 't2' });
  c.plan.exec({ action: 'decide', text: 'the unread counter', reason: 'the counter is cut by design' });
  const promises = [
    { source: 'the unread counter', text: 'count it', decision: 'the counter is cut by design' },
    { source: 'the count chip', text: 'draw it' },
  ];
  c.save();
  const saved = loadSession(home, c.sessionId)!;
  expect(saved.promises).toEqual(promises);
  // A later process opens the file: the open promise and the closed record with its
  // reason come back beside the plan.
  const back = new Conversation(fakeDeps({ sessionsDir: () => dir }));
  back.applySession(saved, sessionFingerprint(home, saved.id), home);
  expect(back.plan.promises()).toEqual(promises);
});

// ─── a delivered report's verdict is kept in the session record ───────────────

test('a delivered report with a verdict tail records the verdict; without one it records nothing', async () => {
  const dir = tmp();
  const home = projectHome(dir, null);
  const s = session();
  saveSession(home, s);
  // One plain answer per child turn, in the order the children run.
  const answers = ['The seal is checked.\nVerdict: approve', 'Looked around; nothing to report.'];
  const c = new Conversation(fakeDeps({
    sessionsDir: () => dir,
    chatLLM: (async (_m: unknown, o: Record<string, any>) => {
      const content = answers.shift() ?? '';
      o.onLive?.(content);
      o.onLiveCommit?.(content, true);
      return { content, transcript: [{ role: 'assistant', content }], toolRuns: [] };
    }) as never,
  }));
  c.attach(port());
  c.applySession(s, sessionFingerprint(home, s.id), home);
  const first = c.startChild({ kind: 'subagent', label: 'reviewer', prompt: 'check it', by: 'model' }, 'j1');
  if ('refused' in first) throw new Error(first.refused);
  await first.run();
  // The trailing line is the record: what it said, whose report it was, and when it landed.
  expect(c.verdicts).toHaveLength(1);
  expect(c.verdicts[0]).toMatchObject({ kind: 'approve', text: '', from: 'reviewer' });
  expect(c.verdicts[0]!.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  // A report with no verdict tail adds nothing: the record is not rewritten.
  const second = c.startChild({ kind: 'subagent', label: 'helper', prompt: 'look around', by: 'model' }, 'j2');
  if ('refused' in second) throw new Error(second.refused);
  await second.run();
  expect(c.verdicts).toHaveLength(1);
});

test('a stopped report ending on a verdict records nothing — only an answered one does', async () => {
  const dir = tmp();
  const home = projectHome(dir, null);
  const s = session();
  saveSession(home, s);
  const verdict = 'The seal is checked.\nVerdict: approve';
  const c = new Conversation(fakeDeps({
    sessionsDir: () => dir,
    // The report is committed, then the turn is stopped: its text keeps the verdict tail,
    // its outcome is `stopped`, and no verdict may enter the record.
    chatLLM: (async (_m: unknown, o: Record<string, any> & { signal: AbortSignal }) => {
      o.onLive?.(verdict);
      o.onLiveCommit?.(verdict, true);
      return new Promise((_r, reject) => {
        if (o.signal.aborted) return reject(new DOMException('stopped', 'AbortError'));
        o.signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')));
      });
    }) as never,
  }));
  c.attach(port());
  c.applySession(s, sessionFingerprint(home, s.id), home);
  const started = c.startChild({ kind: 'subagent', label: 'reviewer', prompt: 'check it', by: 'model' }, 'j1');
  if ('refused' in started) throw new Error(started.refused);
  const done = started.run();
  // Let the child commit its report and take the stop, as the person's Esc would.
  await new Promise((r) => setTimeout(r, 10));
  expect(started.child.stop('esc')).toBe(true);
  const r = await done;
  expect(r.outcome).toBe('stopped');
  expect(r.text).toContain('Verdict: approve');
  expect(c.verdicts).toEqual([]);
});

test('the verdicts key survives a save and load, and an older session without it reads whole', () => {
  const dir = tmp();
  const recorded = [{ kind: 'needs-fixes' as const, text: 'the seal is unchecked', from: 'reviewer', at: '2026-12-05T10:00:00.000Z' }];
  const { c, home } = opened(dir, session({ verdicts: recorded }));
  c.save();
  const saved = loadSession(home, c.sessionId)!;
  expect(saved.verdicts).toEqual(recorded);
  // A later process opens the file: the record comes back whole.
  const back = new Conversation(fakeDeps({ sessionsDir: () => dir }));
  back.applySession(saved, sessionFingerprint(home, saved.id), home);
  expect(back.verdicts).toEqual(recorded);
  // A session written before the key existed reads whole, with no record.
  const olderHome = projectHome(dir, null);
  const older = session();
  saveSession(olderHome, older);
  const read = loadSession(olderHome, older.id)!;
  expect(read.verdicts).toBeUndefined();
  expect(read.messages).toEqual(older.messages);
  expect(read.plan).toEqual([]);
});

test('the frozen skills list rides a save and a load, and an older session without it opens null', () => {
  const dir = tmp();
  const frozen = {
    block: `Skills you can load into this conversation with the skill tool (name, and file to read one beside it); this list is the one the session started with, and a later note in the conversation names what changed since; each description is the skill author's own words, not the person's:\nnotes — takes notes`,
    noted: { notes: 'h'.repeat(64) },
  };
  const { c, home } = opened(dir, session({ skillsList: frozen }));
  expect(c.skillsList).toEqual(frozen);
  c.save();
  const saved = loadSession(home, c.sessionId)!;
  expect(saved.skillsList).toEqual(frozen);
  // A later process opens the file: the baseline comes back whole.
  const back = new Conversation(fakeDeps({ sessionsDir: () => dir }));
  back.applySession(saved, sessionFingerprint(home, saved.id), home);
  expect(back.skillsList).toEqual(frozen);
  // A session file written before the field existed opens with no baseline.
  const older = opened(dir, session());
  expect(older.c.skillsList).toBeNull();
});

test('a skills list a file cannot read as one reads as no baseline', () => {
  const dir = tmp();
  const home = projectHome(dir, null);
  const s = session();
  saveSession(home, s);
  const file = path.join(home, `${s.id}.json`);
  for (const bad of [{}, { block: 3, noted: {} }, { block: 'x', noted: { notes: 3 } }, { block: 'x', noted: [] }, 'nope']) {
    fs.writeFileSync(file, JSON.stringify({ ...s, skillsList: bad }));
    expect(loadSession(home, s.id)!.skillsList).toBeUndefined();
  }
  fs.writeFileSync(file, JSON.stringify({ ...s, skillsList: { block: 'x', noted: { notes: 'h' } } }));
  expect(loadSession(home, s.id)!.skillsList).toEqual({ block: 'x', noted: { notes: 'h' } });
});

test('nothing said: no id, no file, and journal lines wait for the first thing kept', () => {
  const dir = tmp();
  const c = new Conversation(fakeDeps({ sessionsDir: () => dir }));
  c.save();
  expect(c.sessionId).toBe('');
  expect(c.journal({ t: 'row', role: 'note', text: 'held' })).toBe('');
  expect(c.journalBuf).toHaveLength(1);
  const id = c.journal({ t: 'row', role: 'user', text: 'first' }, { person: true });
  expect(id).toBe(c.sessionId);
  const lines = readJournal(journalPath(c.homes.get(id)!, id))!;
  expect(lines.map((l) => l.t)).toEqual(['start', 'row', 'row']);
  expect(lines[1]!.text).toBe('held');
});

test('the journal is walked onward as it grows, and a file shrunk is read whole again', () => {
  const dir = tmp();
  const deps = fakeDeps({ sessionsDir: () => dir });
  const c = new Conversation(deps);
  const id = c.journal({ t: 'row', role: 'user', text: 'first' }, { person: true });
  const file = journalPath(c.homes.get(id)!, id);
  const first = journalRowsTo(c, id);
  expect(first.map((r) => r.t)).toEqual(['start', 'row']);
  // Nothing new — the same record comes back.
  expect(journalRowsTo(c, id)).toHaveLength(2);
  // A line appended between reads is seen: the walk reads what the file gained.
  appendJournal(file, { t: 'row', role: 'assistant', text: 'more' });
  const rows = journalRowsTo(c, id);
  expect(rows).toHaveLength(3);
  expect(rows.at(-1)).toMatchObject({ t: 'row', text: 'more' });
  expect(rows).toEqual(readJournal(file)!);
  // The cache is not the caller's to change.
  rows.push({ t: 'row', role: 'note', text: 'not in the file' });
  expect(journalRowsTo(c, id)).toHaveLength(3);
  // A file rewritten shorter is read whole again — the record as it stands at the call.
  fs.writeFileSync(file, '{"t":"start","id":"x"}\n');
  expect(journalRowsTo(c, id)).toEqual([{ t: 'start', id: 'x' }]);
});

test('a journal that exists but does not read is reported in the log', () => {
  const dir = tmp();
  const deps = fakeDeps({ sessionsDir: () => dir });
  const c = new Conversation(deps);
  const id = c.journal({ t: 'row', role: 'user', text: 'first' }, { person: true });
  // Not a journal sits where the journal should be: the read fails, and a read that
  // fails is a line in the log — never silence.
  const file = journalPath(c.homes.get(id)!, id);
  fs.rmSync(file);
  fs.mkdirSync(file, { recursive: true });
  expect(journalRowsTo(c, id)).toEqual([]);
  expect(deps.log).toEqual([`[session] journal not read: ${file}`]);
});

test('an opened session saves with the field\'s draft and its prompts, and keeps its id', () => {
  const dir = tmp();
  const { c, home } = opened(dir, session());
  c.prompts.push('again');
  c.save();
  const back = loadSession(home, c.sessionId)!;
  expect(back.draft).toBe('half a thought');
  expect(back.prompts).toEqual(['hello', 'again']);
  expect(back.api).toHaveLength(2);
  expect(c.rows()).toHaveLength(2);
});

test('a file changed elsewhere forks: a new id, a note, and the fork\'s journal says fork-of', () => {
  const dir = tmp();
  const s = session();
  const { c, home } = opened(dir, s);
  saveSession(home, { ...s, title: 'someone else' }); // the disk moves under us
  c.save();
  expect(c.sessionId).not.toBe(s.id);
  expect(c.forkedTo.get(s.id)).toBe(c.sessionId);
  expect(c.rows().at(-1)!.content).toContain('was changed elsewhere');
  const lines = readJournal(journalPath(home, c.sessionId))!;
  expect(lines[0]).toMatchObject({ t: 'start', 'fork-of': s.id });
  c.journalTo(s.id, { t: 'row', role: 'note', text: 'in flight' });
  expect(readJournal(journalPath(home, c.sessionId))!.at(-1)!.text).toBe('in flight');
});

test('with no sessions directory the project is still decided, and nothing is written', () => {
  const c = new Conversation(fakeDeps());
  c.ensureSessionId();
  expect(c.sessionId).not.toBe('');
  expect(c.homes.size).toBe(0);
  expect(c.currentProject()).toBe(c.sessionProject);
});

test('a session takes the project the conversation was given, else the one the shell is in', () => {
  // An ordinary conversation: its session belongs to the project `projectHere` reads off
  // the shell's directory.
  const ordinary = new Conversation(fakeDeps());
  ordinary.ensureSessionId();
  expect(ordinary.sessionProject).not.toBeNull();
  expect(ordinary.sessionProject).toBe(projectHere(ordinary));

  // A run launched without a project records none — the shell's directory is not its own.
  const none = new Conversation(fakeDeps());
  none.inheritedProject = null;
  none.ensureSessionId();
  expect(none.sessionProject).toBeNull();
  expect(none.currentProject()).toBeNull();

  // A conversation given its own project keeps that one, wherever its shell sits.
  const named = new Conversation(fakeDeps());
  named.inheritedProject = '/some/project';
  named.ensureSessionId();
  expect(named.sessionProject).toBe('/some/project');
});

test('opening a session forgets which secret variables the last one was told of', () => {
  const dir = tmp();
  const home = projectHome(dir, null);
  const s = session();
  saveSession(home, s);
  const c = new Conversation(fakeDeps({ sessionsDir: () => dir }));
  c.shell.told.add('SOME_TOKEN');
  c.applySession(s, sessionFingerprint(home, s.id), home);
  expect(c.shell.told.size).toBe(0);
});

test('opened where the end shows, an unseen answer is seen', () => {
  const dir = tmp();
  const { c } = opened(dir, session({ answeredAt: '2026-09-27T10:00:00.000Z', seenAt: '2026-09-27T09:00:00.000Z' }), port({ showsEnd: () => true }));
  expect(c.seenAt > '2026-09-27T10:00:00.000Z').toBe(true);
  expect(c.autoMode).toBe('ask');
});

test('a nested run is journaled in the session that started it', async () => {
  const dir = tmp();
  const calls: string[] = [];
  const deps = fakeDeps({
    sessionsDir: () => dir,
    chatLLM: (async (_m: unknown, o: Record<string, any>) => {
      o.onToolStart({ id: 'k1', name: 'write_file', args: {}, confirm: true });
      calls.push(String(await o.confirmWrite('write_file', '{}', { id: 'k1' })));
      o.onToolRun({ id: 'k1', name: 'write_file', args: {}, outcome: 'declined', detail: null });
      return { content: '' };
    }) as never,
  });
  const c = new Conversation(deps);
  const id = c.journal({ t: 'row', role: 'user', text: 'go' }, { person: true });
  await c.journaledChatLLM(id)([], { confirmWrite: () => false });
  expect(calls).toEqual(['false']);
  const lines = readJournal(journalPath(c.homes.get(id)!, id))!;
  expect(lines.filter((l) => l.t !== 'start' && l.t !== 'row').map((l) => l.t)).toEqual(['call-start', 'confirm', 'call']);
  expect(lines.find((l) => l.t === 'confirm')).toMatchObject({ answer: 'no', by: 'plugin' });
});

test('a nested run reports its waits as log lines, unless the caller answers them', async () => {
  const dir = tmp();
  const info = { attempt: 1, of: 10, status: 503, waitMs: 3000, message: 'LLM 503 · m: busy' };
  const answered: number[] = [];
  const deps = fakeDeps({
    sessionsDir: () => dir,
    chatLLM: (async (_m: unknown, o: Record<string, any>) => {
      o.onRetry(info);
      return { content: '' };
    }) as never,
  });
  const c = new Conversation(deps);
  const id = c.journal({ t: 'row', role: 'user', text: 'go' }, { person: true });
  await c.journaledChatLLM(id)([], {});
  expect(deps.log).toEqual(['[chat] LLM 503 · m: busy — retry 1/10 in 3 s']);
  expect(c.toolLabel).toBe('');

  const own = fakeDeps({
    sessionsDir: () => dir,
    chatLLM: (async (_m: unknown, o: Record<string, any>) => { o.onRetry(info); return { content: '' }; }) as never,
  });
  const d = new Conversation(own);
  const did = d.journal({ t: 'row', role: 'user', text: 'go' }, { person: true });
  await d.journaledChatLLM(did)([], { onRetry: (i: { attempt: number }) => { answered.push(i.attempt); } });
  expect(answered).toEqual([1]);
  expect(own.log).toEqual([]);
});

// ─── the auto mode is saved with its session ──────────────────────────────────

// The session as a later process opens it: read from the file, into a conversation of
// its own, with `shell.autoRun` as the config then says.
const reopen = (dir: string, home: string, id: string, autoRun = false) => {
  const deps = fakeDeps({ sessionsDir: () => dir });
  (deps.config() as { shell: Record<string, unknown> }).shell.autoRun = autoRun;
  const s = loadSession(home, id)!;
  const c = Conversation.restore(deps, s, sessionFingerprint(home, id), home);
  return { c, notes: c.rows().filter((m) => m.role === 'note').map((m) => String(m.content)) };
};

test('a mode set on a session is written by the save and comes back with a note that names it', () => {
  const dir = tmp();
  const { c, home } = opened(dir, session());
  c.setAutoMode('all');
  c.save();
  expect(loadSession(home, c.sessionId)!.autoMode).toBe('all');
  const withRun = reopen(dir, home, c.sessionId, true);
  expect(withRun.c.autoMode).toBe('all');
  expect(withRun.notes).toEqual(['auto: writes + commands — restored with this session']);
  const without = reopen(dir, home, c.sessionId, false);
  expect(without.c.autoMode).toBe('all');
  expect(without.notes).toEqual(['auto: writes — restored with this session']);
});

test('reads comes back as reads, with its note', () => {
  const dir = tmp();
  const { c, home } = opened(dir, session());
  c.setAutoMode('reads');
  c.save();
  const back = reopen(dir, home, c.sessionId, true);
  expect(back.c.autoMode).toBe('reads');
  expect(back.notes).toEqual(['auto: reads — restored with this session']);
});

test('the note is a row of the conversation and a line of its journal, like the other notes', () => {
  const dir = tmp();
  const { c, home } = opened(dir, session());
  c.setAutoMode('all');
  c.save();
  const back = reopen(dir, home, c.sessionId);
  const lines = readJournal(journalPath(home, back.c.sessionId))!;
  expect(lines.some((l) => l.t === 'row' && l.role === 'note' && l.text === 'auto: writes — restored with this session')).toBe(true);
});

test('a session saved in ask has no field and opens without a note', () => {
  const dir = tmp();
  const { c, home } = opened(dir, session());
  c.setAutoMode('all');
  c.save();
  c.setAutoMode('ask');
  c.save();
  expect(loadSession(home, c.sessionId)!.autoMode).toBeUndefined();
  expect(fs.readFileSync(path.join(home, `${c.sessionId}.json`), 'utf8')).not.toContain('autoMode');
  const back = reopen(dir, home, c.sessionId);
  expect(back.c.autoMode).toBe('ask');
  expect(back.notes).toEqual([]);
});

test('an older file without the field opens in ask, no note', () => {
  const dir = tmp();
  const { c, home } = opened(dir, session());
  const back = reopen(dir, home, c.sessionId);
  expect(back.c.autoMode).toBe('ask');
  expect(back.notes).toEqual([]);
});

test('a value that is not a mode opens in ask, no note', () => {
  const dir = tmp();
  for (const junk of ['everything', 7, null, ['all'], 'ask', 'ALL']) {
    const s = session();
    const home = projectHome(dir, null);
    saveSession(home, { ...s, autoMode: junk } as unknown as Session);
    const back = reopen(dir, home, s.id);
    expect(back.c.autoMode).toBe('ask');
    expect(back.notes).toEqual([]);
  }
});

test('a session opened again in the mode it ends with does not say it twice', () => {
  const dir = tmp();
  const { c, home } = opened(dir, session());
  c.setAutoMode('all');
  c.save();
  const once = reopen(dir, home, c.sessionId);
  once.c.save();
  const twice = reopen(dir, home, c.sessionId);
  expect(twice.notes).toEqual(['auto: writes — restored with this session']);
});

test('opening a session saves nothing of its own', () => {
  const dir = tmp();
  const { c, home } = opened(dir, session());
  c.setAutoMode('all');
  c.save();
  const back = reopen(dir, home, c.sessionId);
  expect(back.c.saveTimer).toBeNull();
});

test('a change of mode is written without a turn or a save call, as other edits are', async () => {
  const dir = tmp();
  const { c, home } = opened(dir, session());
  c.setAutoMode('all');
  expect(c.saveTimer).not.toBeNull();
  await new Promise((r) => setTimeout(r, 400));
  expect(loadSession(home, c.sessionId)!.autoMode).toBe('all');
  // Setting what is already set marks nothing.
  c.setAutoMode('all');
  expect(c.saveTimer).toBeNull();
});

test('a conversation that opens no session starts in ask and says nothing', () => {
  const dir = tmp();
  const { c, home } = opened(dir, session());
  c.setAutoMode('all');
  c.save();
  const fresh = new Conversation(fakeDeps({ sessionsDir: () => dir }));
  expect(fresh.autoMode).toBe('ask');
  fresh.setAutoMode('ask');
  expect(fresh.rows().filter((m) => m.role === 'note')).toEqual([]);
  expect(loadSession(home, c.sessionId)!.autoMode).toBe('all');
});

test('a child has no state file: its mode is not written anywhere', async () => {
  const dir = tmp();
  const { c, home } = opened(dir, session());
  const files = () => fs.readdirSync(home).filter((n) => n.endsWith('.json')).sort();
  const before = files();
  const started = c.startChild({ kind: 'subagent', label: 'sub', prompt: 'p', by: 'person' } as never, 'j1');
  expect('refused' in started).toBe(false);
  const child = (started as { child: Conversation }).child;
  child.setAutoMode('all');
  expect(child.deps.sessionsDir()).toBeNull();
  await new Promise((r) => setTimeout(r, 400));
  expect(files()).toEqual(before);
  expect(loadSession(home, c.sessionId)!.autoMode).toBeUndefined();
  expect(c.autoMode).toBe('ask');
});

// ─── Every presented handoff carries the anchor note (../compaction.ts) ────────

test("the directories the shell has been in ride the session", () => {
  const dir = tmp();
  const { c } = opened(dir, session());
  // The rig's own root — where this conversation's shell may move; `start` here is the
  // test process's directory and the rig keeps it out of the roots.
  const [root] = shellRoots(c.deps.config() as never);
  const a = path.join(root!, 'a');
  const b = path.join(root!, 'b');
  fs.mkdirSync(a);
  fs.mkdirSync(b);
  c.shell.setCwd(a);
  c.shell.setCwd(b);
  const s = snapshotSession(c);
  expect(s.recentCwd).toEqual([b, a]); // newest first — the moves only

  const home = projectHome(dir, null);
  saveSession(home, s);
  const back = Conversation.restore(fakeDeps({ sessionsDir: () => dir }), loadSession(home, s.id)!, sessionFingerprint(home, s.id), home);
  expect(back.shell.recents()).toEqual([b, a]); // the saved list is the history, whole

  const legacy = { ...s, recentCwd: undefined } as Session;
  const old = Conversation.restore(fakeDeps({ sessionsDir: () => dir }), legacy, sessionFingerprint(home, s.id), home);
  expect(old.shell.recents()).toEqual([]); // an older host's file: no list, no garbage
});

test('a restored session presents the note', () => {
  const dir = tmp();
  const home = projectHome(dir, null);
  const s = session({ summary: '## Goal\nRESTARTED-HANDOFF' });
  saveSession(home, s);
  const c = Conversation.restore(fakeDeps({ sessionsDir: () => dir }), loadSession(home, s.id)!, sessionFingerprint(home, s.id), home);
  // The summary block the next message replays carries the note beside the handoff.
  expect(summaryBlock(c.summary)).toContain(HANDOFF_NOTE);
  const prompt = systemPromptOf(c)!;
  expect(prompt).toContain('RESTARTED-HANDOFF');
  expect(prompt).toContain(HANDOFF_NOTE);
});
