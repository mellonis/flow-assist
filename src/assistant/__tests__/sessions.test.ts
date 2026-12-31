import { expect, spyOn, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { chatRows } from '../../views/modals.js';
import {
  KEEP_MESSAGES, KEEP_VIEWS, SEARCH_TEXT_MAX, SESSION_VERSION, TITLE_MAX, acquireLock, archiveSession, closeSession, cutTitle, journalPath, journalGzPath,
  subJournalPath, listSessions, loadSession,
  lockPath, lockState, makeLockToken, moveSessionToProject, newSessionId, normalizeViews, pruneSessions, releaseLock, sweepJournals, removeSession, renameSession,
  deleteSession, saveSession, searchText, sessionFingerprint, sessionFingerprintsEqual, sessionRev, sessionRows, sessionTitle, unarchiveSession,
  dropEmptyDirs, projectHome, projectOf, projectSessions, sessionsDir, trimHistory, trimScreen, unseenAnswer, type RunSource, type Session,
} from '../sessions.ts';
import { whereNote } from '../session-text.ts';

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sess-')), 'sessions');
const session = (over: Partial<Session> = {}): Session => ({
  version: SESSION_VERSION, id: newSessionId(), title: '', createdAt: '2026-09-21T10:00:00.000Z', updatedAt: '2026-09-21T10:00:00.000Z',
  messages: [{ role: 'user', content: 'как тренд по ABC-341?' }, { role: 'assistant', content: 'Вверх.', duration: 1200 }],
  api: [{ role: 'user', content: 'как тренд по ABC-341?' }, { role: 'assistant', content: 'Вверх.' }],
  summary: '', plan: [{ id: 1, text: 'посмотреть', status: 'done' }], usage: { promptTokens: 900, completionTokens: 40 },
  prompts: ['как тренд по ABC-341?'], draft: 'а на след', ...over,
});

test('recentCwd keeps only strings — a wrong shape reads as an empty list', () => {
  const dir = tmp();
  const s = session();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${s.id}.json`), JSON.stringify({ ...s, recentCwd: ['/a', 5, null, '/b', {}] }));
  expect(loadSession(dir, s.id)!.recentCwd).toEqual(['/a', '/b']);
  fs.writeFileSync(path.join(dir, `${s.id}.json`), JSON.stringify({ ...s, recentCwd: 'oops' }));
  expect(loadSession(dir, s.id)!.recentCwd).toEqual([]);
});

test('a session is saved whole and read back; only the person can read it', () => {
  const dir = tmp();
  const s = session();
  saveSession(dir, s);
  const back = loadSession(dir, s.id)!;
  expect(back.messages).toEqual(s.messages);
  expect(back.api).toEqual(s.api);
  expect(back.plan).toEqual(s.plan);
  expect(back.usage).toEqual(s.usage);
  expect(back.draft).toBe('а на след');
  expect(back.title).toBe('как тренд по ABC-341?');
  expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
  expect(fs.statSync(path.join(dir, `${s.id}.json`)).mode & 0o777).toBe(0o600);
  expect(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([]); // no temp file left
});

test("a session keeps what the chat was about; one saved as `issue` still reads", () => {
  const dir = tmp();
  const s = session({ subject: 'DOC-7' });
  saveSession(dir, s);
  expect(loadSession(dir, s.id)!.subject).toBe('DOC-7');
  // Saved by an older build under its old name — a number, even.
  const old = session({ id: newSessionId() });
  saveSession(dir, { ...old, issue: 42 } as Session);
  expect(loadSession(dir, old.id)!.subject).toBe('42');
  const none = session({ id: newSessionId() });
  saveSession(dir, none);
  expect(loadSession(dir, none.id)!.subject).toBeNull();
});

test('an answer still being written is not saved as a message', () => {
  const dir = tmp();
  const s = session({ messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: '', live: 'полови' }] });
  saveSession(dir, s);
  expect(loadSession(dir, s.id)!.messages[1]).toEqual({ role: 'assistant', content: '' });
});

test('a long conversation keeps its latest messages', () => {
  const dir = tmp();
  const many = Array.from({ length: KEEP_MESSAGES + 50 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: String(i) }));
  const s = session({ messages: many, api: many });
  saveSession(dir, s);
  const back = loadSession(dir, s.id)!;
  expect(back.messages).toHaveLength(KEEP_MESSAGES);
  expect(back.messages.at(-1)).toEqual(many.at(-1));
});

test('views do not push conversation messages out of the state file; they have a smaller cap of their own', () => {
  // Every question ran a command: half the rows are views.
  const rows = Array.from({ length: KEEP_MESSAGES }, (_, i) => [
    { role: i % 2 ? 'assistant' : 'user', content: `m${i}` },
    { role: 'view', content: '', views: [{ kind: 'console', data: { command: `c${i}` }, phase: 'done' }] },
  ]).flat();
  const kept = trimScreen(rows);
  expect(kept.filter((m) => m.role !== 'view')).toHaveLength(KEEP_MESSAGES);
  expect(kept[0]).toEqual({ role: 'user', content: 'm0' });
  expect(kept.filter((m) => m.role === 'view')).toHaveLength(KEEP_VIEWS);
  // The views kept are the newest ones, in their places.
  expect(kept.at(-1)).toEqual(rows.at(-1));
  const dir = tmp();
  const s = session({ messages: rows });
  saveSession(dir, s);
  expect(loadSession(dir, s.id)!.messages.filter((m) => m.role !== 'view')).toHaveLength(KEEP_MESSAGES);
});

test('the model\'s history is cut at a whole turn — never between a call and its result', () => {
  const turn = (n: number, calls: number) => [
    { role: 'user', content: `q${n}` },
    { role: 'assistant', content: null, tool_calls: Array.from({ length: calls }, (_, i) => ({ id: `c${n}_${i}`, type: 'function', function: { name: 'datetime', arguments: '{}' } })) },
    ...Array.from({ length: calls }, (_, i) => ({ role: 'tool', tool_call_id: `c${n}_${i}`, content: 'OK: now' })),
    { role: 'assistant', content: `a${n}` },
  ];
  // 3 + 150 + 3 + 150 + 3 + 150 = 459: a plain cut of the last 400 starts among turn 1's results.
  const api = [...turn(0, 150), ...turn(1, 150), ...turn(2, 150)];
  const kept = trimHistory(api);
  expect(kept.length).toBeLessThanOrEqual(KEEP_MESSAGES);
  expect(kept[0]).toEqual({ role: 'user', content: 'q1' });
  const dir = tmp();
  const s = session({ api });
  saveSession(dir, s);
  expect(loadSession(dir, s.id)!.api[0]).toMatchObject({ role: 'user', content: 'q1' });
  // A last turn longer than the cap by itself is kept whole — a history that starts
  // with an orphan result is refused by a provider.
  const long = [...turn(0, 1), ...turn(1, KEEP_MESSAGES + 10)];
  const whole = trimHistory(long);
  expect(whole[0]).toEqual({ role: 'user', content: 'q1' });
  expect(whole).toHaveLength(KEEP_MESSAGES + 13);
  // A short history is left as it is.
  expect(trimHistory(turn(0, 2))).toEqual(turn(0, 2));
});

test("the where line: the project, the shell's directory named apart only when they differ, and a resumed session's title and last time", () => {
  // A fresh run: the project and the shell are one place — said once.
  expect(whereNote('/w/flowtty-things', '/w/flowtty-things')).toBe('in /w/flowtty-things');
  // A switch moved the shell into another project's directory: both said.
  expect(whereNote('/w/flowtty-things', '/w/prices-index')).toBe('in /w/flowtty-things · shell /w/prices-index');
  // A resumed session carries its own title and when it last moved.
  expect(whereNote('/w/flowtty-things', '/w/prices-index', 'cd - pwd problems', '20:03')).toBe('in /w/flowtty-things · shell /w/prices-index · "cd - pwd problems", last 20:03');
  expect(whereNote('/w/app', '/w/app', 'the deep question', '2026-09-20 09:00')).toBe('in /w/app · "the deep question", last 2026-09-20 09:00');
  // A title the person never gave: no quotes, just the place.
  expect(whereNote('/w/app', null)).toBe('in /w/app');
  expect(whereNote(null, null)).toBe('');
});

test('the list is newest first and skips a file that does not parse', () => {
  const dir = tmp();
  const older = session({ id: '2026-09-20T09-00-00-aaaa', updatedAt: '2026-09-20T09:00:00.000Z' });
  const newer = session({ id: '2026-09-21T09-00-00-bbbb', updatedAt: '2026-09-21T09:00:00.000Z' });
  saveSession(dir, older); saveSession(dir, newer);
  fs.writeFileSync(path.join(dir, '2026-09-21T11-00-00-cccc.json'), '{"version":1,"id":');
  expect(listSessions(dir).map((s) => s.id)).toEqual([newer.id, older.id]);
  closeSession(dir, newer.id);
  expect(listSessions(dir)[0]).toMatchObject({ id: newer.id, closed: true });
});

test('old sessions beyond the limit are removed', () => {
  const dir = tmp();
  for (let d = 1; d <= 5; d++) saveSession(dir, session({ id: `2026-09-0${d}T09-00-00-000${d}`, updatedAt: `2026-09-0${d}T09:00:00.000Z` }));
  expect(pruneSessions(dir, 3)).toBe(2);
  expect(listSessions(dir).map((s) => s.id)).toEqual(['2026-09-05T09-00-00-0005', '2026-09-04T09-00-00-0004', '2026-09-03T09-00-00-0003']);
});

test('under bun test with no dir named, nothing goes to disk; a named dir is used', () => {
  expect(sessionsDir({}, { NODE_ENV: 'test' })).toBeNull();
  expect(sessionsDir({}, {})).toMatch(/flow-assist[/\\]sessions$/);
  expect(sessionsDir({ sessions: { dir: '/tmp/x' } }, { NODE_ENV: 'test' })).toBe('/tmp/x');
  expect(() => loadSession('/tmp', '../../etc/passwd')).not.toThrow();
  expect(loadSession('/tmp', '../../etc/passwd')).toBeNull();
});

test('a view saved while it ran is read back as failed, and an old console view as a record', () => {
  const live = { role: 'view', content: '', views: [{ kind: 'console', data: { command: 'x' }, phase: 'live', startedAt: 5 }] };
  const old = { role: 'view', content: '', views: [{ kind: 'console', command: 'y', text: 't', exitCode: 0, ms: 1, cwd: '~' }] };
  const [a, b] = normalizeViews([live, old]) as { views: Record<string, unknown>[] }[];
  expect(a!.views[0]!.phase).toBe('failed');
  expect(b!.views[0]).toEqual({ kind: 'console', data: { command: 'y', text: 't', exitCode: 0, ms: 1, cwd: '~' }, phase: 'done', startedAt: 0 });
  expect(normalizeViews([{ role: 'user', content: 'hi' }])).toEqual([{ role: 'user', content: 'hi' }]);
});

test('normalizeViews drops a view that has nothing a renderer could draw', () => {
  const good = { kind: 'console', data: { command: 'x' }, phase: 'done', startedAt: 0 };
  const m = { role: 'view', content: '', views: ['a-string', 42, { phase: 'done' }, good] };
  expect(normalizeViews([m])).toEqual([{ role: 'view', content: '', views: [good] }]);
});

test('a session with a live view, a legacy console view and a malformed entry reads back correct and drops the last', () => {
  const dir = tmp();
  const id = newSessionId();
  const file = path.join(dir, `${id}.json`);
  fs.mkdirSync(dir, { recursive: true });
  const raw = {
    version: SESSION_VERSION, id, title: '', createdAt: '2026-09-21T10:00:00.000Z', updatedAt: '2026-09-21T10:00:00.000Z',
    messages: [
      { role: 'view', content: '', views: [{ kind: 'console', data: { command: 'a' }, phase: 'live', startedAt: 5 }] },
      { role: 'view', content: '', views: [{ kind: 'console', command: 'b', text: 't', exitCode: 0, ms: 1, cwd: '~' }] },
      { role: 'view', content: '', views: [{ phase: 'done' }, 7] },
    ],
    api: [], summary: '', plan: [], usage: null, prompts: [], draft: '',
  };
  fs.writeFileSync(file, JSON.stringify(raw));
  const loaded = loadSession(dir, id)! as unknown as { messages: { views: unknown[] }[] };
  expect((loaded.messages[0]!.views[0] as { phase: string }).phase).toBe('failed');
  expect(loaded.messages[1]!.views[0]).toEqual({ kind: 'console', data: { command: 'b', text: 't', exitCode: 0, ms: 1, cwd: '~' }, phase: 'done', startedAt: 0 });
  expect(loaded.messages[2]!.views).toEqual([]);
});

// ─── rev: a save that checks ───────────────────────────────────────────────────

test('saveSession bumps rev on every write and returns the written fingerprint; sessionRev reads it without loading the file', () => {
  const dir = tmp();
  const s = session();
  expect(saveSession(dir, s)).toMatchObject({ rev: 1 });
  expect(sessionRev(dir, s.id)).toBe(1);
  expect(loadSession(dir, s.id)!.rev).toBe(1);
  expect(saveSession(dir, { ...s, draft: 'x' })).toMatchObject({ rev: 2 });
  expect(sessionRev(dir, s.id)).toBe(2);
  expect(loadSession(dir, s.id)!.rev).toBe(2);
  // A session that was never written reads as rev 0, same as a missing file.
  expect(sessionRev(dir, newSessionId())).toBe(0);
});

test('sessionFingerprint carries mtimeMs/size alongside rev, and a missing file reads as the same all-zero fingerprint saveSession returned nothing for yet', () => {
  const dir = tmp();
  const s = session();
  const written = saveSession(dir, s);
  const fp = sessionFingerprint(dir, s.id);
  expect(fp).toEqual(written);
  expect(fp.size).toBeGreaterThan(0);
  expect(fp.mtimeMs).toBeGreaterThan(0);
  expect(sessionFingerprint(dir, newSessionId())).toEqual({ rev: 0, mtimeMs: 0, size: 0 });
  expect(sessionFingerprintsEqual(fp, { ...fp })).toBe(true);
  expect(sessionFingerprintsEqual(fp, { ...fp, size: fp.size + 1 })).toBe(false);
  expect(sessionFingerprintsEqual(fp, { ...fp, mtimeMs: fp.mtimeMs + 1 })).toBe(false);
  expect(sessionFingerprintsEqual(fp, { ...fp, rev: fp.rev + 1 })).toBe(false);
});

// A caller (applySession, src/plugins/assistant.ts) must take the fingerprint
// BEFORE reading a session's content, never after — otherwise a write landing in
// the gap between the two reads is recorded as "seen" even though the content read
// never saw it, and the next save silently overwrites it. This is not something
// loadSession/sessionFingerprint enforce on their own (both are unchanged, simple
// primitives); it is a calling-convention property. What is deterministically
// testable here is the shape of the guarantee: a fingerprint taken before a write
// differs from the disk's fingerprint afterward — so recording the BEFORE value (as
// applySession does, per the caller's own comment) means the next save's
// compare against the disk's CURRENT state disagrees and forks, rather than
// matching and silently overwriting. Taking it AFTER the write — the bug — would
// instead record exactly that current state, indistinguishable from "nothing
// changed."
test('a fingerprint taken before a write differs from the disk afterward — recording the before value is what makes the next save fork', () => {
  const dir = tmp();
  const s = session();
  saveSession(dir, s);

  // The safe order applySession now follows: stat/fingerprint first...
  const before = sessionFingerprint(dir, s.id);
  // ...then, before (or during) the content read, a foreign write lands.
  saveSession(dir, { ...s, messages: [...s.messages, { role: 'user', content: 'RACED IN' }] });
  const loaded = loadSession(dir, s.id)!; // reads whatever is on disk now — the raced-in content
  expect(loaded.messages.some((m) => m.content === 'RACED IN')).toBe(true);

  // Recording `before` (taken ahead of the race) leaves the next save's compare
  // against the disk's current fingerprint disagreeing — a fork, not an overwrite.
  const diskNow = sessionFingerprint(dir, s.id);
  expect(sessionFingerprintsEqual(before, diskNow)).toBe(false);
  // Had the fingerprint instead been taken AFTER the content read (the bug this
  // fixes), it would equal `diskNow` exactly — indistinguishable from "unchanged".
  const afterTheBuggyWay = sessionFingerprint(dir, s.id);
  expect(sessionFingerprintsEqual(afterTheBuggyWay, diskNow)).toBe(true);
});

test('a session with no rev field — an older host — reads and peeks as rev 0', () => {
  const dir = tmp();
  const id = newSessionId();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({
    version: SESSION_VERSION, id, title: '', createdAt: '', updatedAt: '',
    messages: [], api: [], summary: '', plan: [], usage: null, prompts: [], draft: '',
  }));
  expect(sessionRev(dir, id)).toBe(0);
  expect(loadSession(dir, id)!.rev).toBe(0);
});

// ─── ownership lock ────────────────────────────────────────────────────────────

test('acquireLock: free becomes ours, a re-acquire with the same token reads ours', () => {
  const dir = tmp();
  const id = newSessionId();
  expect(acquireLock(dir, id, 'tok-a', { host: 'h1' })).toEqual({ status: 'acquired' });
  expect(acquireLock(dir, id, 'tok-a', { host: 'h1' })).toEqual({ status: 'ours' });
  expect(JSON.parse(fs.readFileSync(path.join(dir, `${id}.lock`), 'utf8'))).toMatchObject({ host: 'h1', token: 'tok-a' });
});

test('acquireLock: a different token on the same host is held while the pid reads alive', () => {
  const dir = tmp();
  const id = newSessionId();
  acquireLock(dir, id, 'tok-a', { host: 'h1', pidAlive: () => true });
  const held = acquireLock(dir, id, 'tok-b', { host: 'h1', pidAlive: () => true });
  expect(held.status).toBe('held');
  expect(held.status === 'held' && held.holder.token).toBe('tok-a');
  // Held is side-effect free: the lock still says tok-a.
  expect(JSON.parse(fs.readFileSync(path.join(dir, `${id}.lock`), 'utf8')).token).toBe('tok-a');
});

test('acquireLock: a dead pid on our own host is stale and is taken over', () => {
  const dir = tmp();
  const id = newSessionId();
  acquireLock(dir, id, 'tok-a', { host: 'h1', pidAlive: () => true });
  const taken = acquireLock(dir, id, 'tok-b', { host: 'h1', pidAlive: () => false });
  expect(taken).toEqual({ status: 'acquired' });
  expect(JSON.parse(fs.readFileSync(path.join(dir, `${id}.lock`), 'utf8')).token).toBe('tok-b');
});

test('acquireLock: a lock from another host is held even if this host would say the pid is dead', () => {
  const dir = tmp();
  const id = newSessionId();
  acquireLock(dir, id, 'tok-a', { host: 'h1' });
  const held = acquireLock(dir, id, 'tok-b', { host: 'h2', pidAlive: () => false });
  expect(held.status).toBe('held');
  expect(held.status === 'held' && held.holder.host).toBe('h1');
});

test('releaseLock only removes a lock this token owns', () => {
  const dir = tmp();
  const id = newSessionId();
  acquireLock(dir, id, 'tok-a', { host: 'h1' });
  releaseLock(dir, id, 'tok-b'); // not ours — no-op
  expect(acquireLock(dir, id, 'tok-c', { host: 'h1', pidAlive: () => true }).status).toBe('held');
  releaseLock(dir, id, 'tok-a');
  expect(acquireLock(dir, id, 'tok-c', { host: 'h1' })).toEqual({ status: 'acquired' });
  releaseLock(dir, id, 'nope'); // an already-gone file — still a no-op, never throws
});

test('makeLockToken makes a distinct token each time', () => {
  expect(makeLockToken()).not.toBe(makeLockToken());
});

test('lockPath names the lock beside the session file', () => {
  const dir = tmp();
  const id = newSessionId();
  expect(lockPath(dir, id)).toBe(path.join(dir, `${id}.lock`));
});

test('acquireLock: an unreadable lock file is held while recent, and taken over once it is stale (older than 5s)', () => {
  const dir = tmp();
  const id = newSessionId();
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.lock`);
  fs.writeFileSync(file, 'not json{{{'); // a create racing its write, or corruption

  const recent = acquireLock(dir, id, 'tok-a', { host: 'h1' });
  expect(recent.status).toBe('held');
  // Held is side-effect free: the corrupt bytes are still there, untouched.
  expect(fs.readFileSync(file, 'utf8')).toBe('not json{{{');

  const old = new Date(Date.now() - 6000);
  fs.utimesSync(file, old, old);
  const taken = acquireLock(dir, id, 'tok-a', { host: 'h1' });
  expect(taken).toEqual({ status: 'acquired' });
  expect(JSON.parse(fs.readFileSync(file, 'utf8')).token).toBe('tok-a');
});

test('acquireLock: an unreadable lock right at the 5s edge reads held just inside it and stale just past it', () => {
  const dir = tmp();
  const id = newSessionId();
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.lock`);

  fs.writeFileSync(file, 'garbage');
  const justInside = new Date(Date.now() - 4000);
  fs.utimesSync(file, justInside, justInside);
  expect(acquireLock(dir, id, 'tok-a', { host: 'h1' }).status).toBe('held');

  fs.writeFileSync(file, 'garbage');
  const justPast = new Date(Date.now() - 5001);
  fs.utimesSync(file, justPast, justPast);
  expect(acquireLock(dir, id, 'tok-a', { host: 'h1' })).toEqual({ status: 'acquired' });
});

// ─── pruneSessions leaves a held session and its lock alone ────────────────────

test('pruneSessions never deletes a session whose lock is currently held, but does remove it once released', () => {
  const dir = tmp();
  saveSession(dir, session({ id: '2026-09-01T09-00-00-0001', updatedAt: '2026-09-01T09:00:00.000Z' }));
  saveSession(dir, session({ id: '2026-09-02T09-00-00-0002', updatedAt: '2026-09-02T09:00:00.000Z' }));
  // Our own live lock on the older one (a real, definitely-alive pid) — still "held"
  // as far as pruneSessions, which has no token of its own, can tell.
  acquireLock(dir, '2026-09-01T09-00-00-0001', 'tok-a');

  expect(pruneSessions(dir, 0)).toBe(1); // only the unlocked one goes
  expect(listSessions(dir).map((s) => s.id)).toEqual(['2026-09-01T09-00-00-0001']);

  releaseLock(dir, '2026-09-01T09-00-00-0001', 'tok-a');
  expect(pruneSessions(dir, 0)).toBe(1);
  expect(listSessions(dir)).toEqual([]);
});

test('pruneSessions sweeps a .lock file whose session is already gone, but leaves one that is still held', () => {
  const dir = tmp();
  fs.mkdirSync(dir, { recursive: true });
  const orphanId = newSessionId();
  const heldOrphanId = newSessionId();
  // A dead process's lock, session file never existed (or was deleted by hand) — an orphan to sweep.
  const dead = spawnSync('true');
  fs.writeFileSync(lockPath(dir, orphanId), JSON.stringify({ pid: dead.pid, host: os.hostname(), token: 'tok-a', at: new Date().toISOString() }), { mode: 0o600 });
  // A live process's lock, same situation otherwise — left alone.
  acquireLock(dir, heldOrphanId, 'tok-b');

  pruneSessions(dir, 0);
  expect(fs.existsSync(lockPath(dir, orphanId))).toBe(false);
  expect(fs.existsSync(lockPath(dir, heldOrphanId))).toBe(true);
});

// ─── titles ────────────────────────────────────────────────────────────────────

test('a title is the first line the person wrote, whitespace collapsed, cut at TITLE_MAX code points', () => {
  expect(cutTitle('  fix the build\nit fails on CI\n')).toBe('fix the build');
  expect(cutTitle('\n\n  second   try  ')).toBe('second try');
  // A NEL (U+0085, drawn as a line break on some terminals) folds to a space, as in a label.
  expect(cutTitle('fix\u0085the build')).toBe('fix the build');
  const long = 'ж'.repeat(TITLE_MAX + 5);
  expect(Array.from(cutTitle(long))).toHaveLength(TITLE_MAX);
  expect(cutTitle(long).endsWith('…')).toBe(true);
  expect(cutTitle('   ')).toBe('');
  expect(sessionTitle([{ role: 'note', content: 'kept' }, { role: 'user', content: 'first line\nsecond line' }])).toBe('first line');
  expect(sessionTitle([{ role: 'shell', command: 'git status\n', content: '' }])).toBe('! git status');
});

// ─── the picker's rows, and writes that respect the lock ─────────────────────────

// Alive is only this process, as the real check would say of every lock these tests
// write: a fake that called any pid alive would read a dead holder as held.
const alive = {
  host: 'h1',
  pidAlive: (pid: number) => {
    expect(Number.isInteger(pid) && pid > 0).toBe(true);
    return pid === process.pid;
  },
};

test('sessionRows: newest first, each with its title, size, message count and whose it is; a broken file is left out', () => {
  const dir = tmp();
  const oldest = session({ id: '2026-09-19T09-00-00-aaaa', updatedAt: '2026-09-19T09:00:00.000Z' });
  const older = session({ id: '2026-09-20T09-00-00-bbbb', updatedAt: '2026-09-20T09:00:00.000Z' });
  const newer = session({ id: '2026-09-21T09-00-00-cccc', updatedAt: '2026-09-21T09:00:00.000Z', title: 'Named by hand' });
  for (const s of [oldest, older, newer]) saveSession(dir, s);
  fs.writeFileSync(path.join(dir, '2026-09-21T11-00-00-dddd.json'), '{"version":1,"id":');
  acquireLock(dir, older.id, 'tok-other', alive);
  acquireLock(dir, newer.id, 'tok-me', alive);
  const rows = sessionRows(dir, 'tok-me', alive);
  expect(rows.map((r) => [r.id, r.title, r.lock, r.turns])).toEqual([
    [newer.id, 'Named by hand', 'ours', 1],
    [older.id, 'как тренд по ABC-341?', 'held', 1],
    [oldest.id, 'как тренд по ABC-341?', 'free', 1],
  ]);
  expect(rows[0]!.bytes).toBe(fs.statSync(path.join(dir, `${newer.id}.json`)).size);
  expect(rows[0]!.text).toContain('вверх.');
  expect(fs.existsSync(lockPath(dir, oldest.id))).toBe(false); // listing only reads the locks
  expect(sessionRows(path.join(dir, 'missing'), 'tok-me')).toEqual([]);
});

test("sessionRows and loadSession copy a run's source from the file; a shape no reader knows reads as none", () => {
  const dir = tmp();
  const source: RunSource = { kind: 'pipeline', name: 'release-notes', agent: 'release-notes', trigger: { kind: 'schedule', id: 'morning-digest' } };
  const ran = session({ id: '2026-09-21T09-00-00-aaaa', source });
  // An ordinary chat keeps none, and a value a reader cannot name reads as none at all.
  const chat = session({ id: '2026-09-21T09-00-00-bbbb' });
  for (const s of [ran, chat]) saveSession(dir, s);
  fs.writeFileSync(path.join(dir, '2026-09-21T09-00-00-cccc.json'), JSON.stringify({
    ...session({ id: '2026-09-21T09-00-00-cccc' }),
    source: { kind: 'pipeline', name: 'release-notes', agent: 'release-notes', trigger: { kind: 'nowhere' } },
  }));
  expect(loadSession(dir, ran.id)!.source).toEqual(source);
  const rows = sessionRows(dir, 'tok-me', alive);
  expect(rows.find((r) => r.id === ran.id)?.source).toEqual(source);
  expect(rows.find((r) => r.id === chat.id)?.source).toBeUndefined();
  expect(rows.find((r) => r.id === '2026-09-21T09-00-00-cccc')?.source).toBeUndefined();
});

test('searchText keeps the person, the answers and the commands, lower-cased — and the NEWEST text when it runs long', () => {
  expect(searchText([
    { role: 'user', content: 'Fix The Build' }, { role: 'assistant', content: 'Done.' },
    { role: 'shell', command: 'bun test', content: 'lots of output' }, { role: 'note', content: 'a note' },
    { role: 'user', content: 'host ask', hostAsk: true }, null, 'stray',
  ])).toBe('fix the build\ndone.\nbun test');
  const t = searchText([{ role: 'user', content: `old-word ${'x'.repeat(SEARCH_TEXT_MAX)}` }, { role: 'user', content: 'new-word' }]);
  expect(t.length).toBeLessThanOrEqual(SEARCH_TEXT_MAX);
  expect(t).toContain('new-word');
  expect(t).not.toContain('old-word');
});

test('lockState reads free, ours and held without touching the lock file', () => {
  const dir = tmp();
  const id = newSessionId();
  fs.mkdirSync(dir, { recursive: true });
  expect(lockState(dir, id, 'tok-me', alive)).toBe('free');
  expect(fs.existsSync(lockPath(dir, id))).toBe(false);
  acquireLock(dir, id, 'tok-me', alive);
  expect(lockState(dir, id, 'tok-me', alive)).toBe('ours');
  expect(lockState(dir, id, 'tok-other', alive)).toBe('held');
  expect(lockState(dir, id, 'tok-other', { host: 'h1', pidAlive: () => false })).toBe('free'); // stale
  expect(JSON.parse(fs.readFileSync(lockPath(dir, id), 'utf8')).token).toBe('tok-me');
});

test('renameSession writes the title into the file, keeps updatedAt and leaves no lock; it never writes a held session or this token’s own', () => {
  const dir = tmp();
  const s = session();
  saveSession(dir, s);
  expect(renameSession(dir, s.id, '  Deploy notes\nsecond line', 'tok-me', alive)).toBe('renamed');
  const back = loadSession(dir, s.id)!;
  expect(back.title).toBe('Deploy notes');
  expect(back.updatedAt).toBe(s.updatedAt); // a rename does not move a session up the list
  expect(fs.existsSync(lockPath(dir, s.id))).toBe(false);

  acquireLock(dir, s.id, 'tok-other', alive);
  expect(renameSession(dir, s.id, 'Other', 'tok-me', alive)).toBe('held');
  expect(loadSession(dir, s.id)!.title).toBe('Deploy notes');
  expect(JSON.parse(fs.readFileSync(lockPath(dir, s.id), 'utf8')).token).toBe('tok-other');
  releaseLock(dir, s.id, 'tok-other');

  acquireLock(dir, s.id, 'tok-me', alive);
  expect(renameSession(dir, s.id, 'Mine', 'tok-me', alive)).toBe('ours'); // its chat saves its own title
  expect(loadSession(dir, s.id)!.title).toBe('Deploy notes');
  expect(fs.existsSync(lockPath(dir, s.id))).toBe(true); // our lock is not released by a refusal

  const gone = newSessionId();
  expect(renameSession(dir, gone, 'x', 'tok-me', alive)).toBe('missing');
  expect(fs.existsSync(lockPath(dir, gone))).toBe(false);
});

test('removeSession deletes an idle session and its lock; a held one and this token’s own stay', () => {
  const dir = tmp();
  const idle = session({ id: '2026-09-20T09-00-00-aaaa' });
  const held = session({ id: '2026-09-20T09-00-00-bbbb' });
  const mine = session({ id: '2026-09-20T09-00-00-cccc' });
  for (const s of [idle, held, mine]) saveSession(dir, s);
  acquireLock(dir, held.id, 'tok-other', alive);
  acquireLock(dir, mine.id, 'tok-me', alive);
  expect(removeSession(dir, idle.id, 'tok-me', alive)).toBe('deleted');
  expect(fs.existsSync(path.join(dir, `${idle.id}.json`))).toBe(false);
  expect(fs.existsSync(lockPath(dir, idle.id))).toBe(false);
  expect(removeSession(dir, held.id, 'tok-me', alive)).toBe('held');
  expect(fs.existsSync(path.join(dir, `${held.id}.json`))).toBe(true);
  expect(JSON.parse(fs.readFileSync(lockPath(dir, held.id), 'utf8')).token).toBe('tok-other');
  expect(removeSession(dir, mine.id, 'tok-me', alive)).toBe('ours');
  expect(fs.existsSync(path.join(dir, `${mine.id}.json`))).toBe(true);
  expect(JSON.parse(fs.readFileSync(lockPath(dir, mine.id), 'utf8')).token).toBe('tok-me'); // the open chat stays protected
});

// ─── sessions per project ─────────────────────────────────────────────────────

test('subJournalPath puts a subagent\'s journal flat in its session\'s .sub directory and refuses an id that is not one', () => {
  const home = path.join(os.tmpdir(), 'fa-home');
  expect(subJournalPath(home, '2026-09-21T09-00-00-aaaa', '2026-09-21T09-00-01-bbbb')).toBe(path.join(home, '2026-09-21T09-00-00-aaaa.sub', '2026-09-21T09-00-01-bbbb.log.jsonl'));
  expect(() => subJournalPath(home, '../x', '2026-09-21T09-00-01-bbbb')).toThrow(/not a session id/);
  expect(() => subJournalPath(home, '2026-09-21T09-00-00-aaaa', 'c1')).toThrow(/not a session id/);
});

test('moveSessionToProject moves the state file, its journal and a .sub directory into another project\'s mirror, rewriting `project` and leaving every other field untouched', () => {
  const root = tmp();
  const fromHome = projectHome(root, '/Users/me/from');
  const toHome = projectHome(root, '/Users/me/to');
  const s = session({ id: '2026-09-21T09-00-00-aaaa', project: '/Users/me/from' });
  saveSession(fromHome, s);
  fs.writeFileSync(journalPath(fromHome, s.id), '{"t":"start"}\n');
  fs.mkdirSync(path.join(fromHome, `${s.id}.sub`));
  fs.writeFileSync(path.join(fromHome, `${s.id}.sub`, 'a.bin'), 'x');
  const before = JSON.parse(fs.readFileSync(path.join(fromHome, `${s.id}.json`), 'utf8'));

  expect(moveSessionToProject(fromHome, s.id, root, '/Users/me/to', 'tok-me', alive)).toBe('moved');

  expect(fs.existsSync(path.join(fromHome, `${s.id}.json`))).toBe(false);
  expect(fs.existsSync(journalPath(fromHome, s.id))).toBe(false);
  expect(fs.existsSync(path.join(fromHome, `${s.id}.sub`))).toBe(false);
  expect(fs.existsSync(lockPath(fromHome, s.id))).toBe(false); // released, at the source
  const after = JSON.parse(fs.readFileSync(path.join(toHome, `${s.id}.json`), 'utf8'));
  expect(after).toEqual({ ...before, project: '/Users/me/to' }); // every other field untouched
  expect(fs.existsSync(journalPath(toHome, s.id))).toBe(true);
  expect(fs.readFileSync(path.join(toHome, `${s.id}.sub`, 'a.bin'), 'utf8')).toBe('x');
  expect(loadSession(toHome, s.id)!.project).toBe('/Users/me/to');
});

test('moveSessionToProject carries the state-file mirror a crashed run left behind, and leaves none at the source', () => {
  const root = tmp();
  const fromHome = projectHome(root, '/Users/me/from');
  const toHome = projectHome(root, '/Users/me/to');
  const s = session({ id: '2026-09-21T09-00-00-ffff', project: '/Users/me/from' });
  saveSession(fromHome, s);
  // No live chat holds this session — a move takes its lock — so the writer's own
  // "directory changed" path never runs for it: the mirror would stay behind for good.
  fs.writeFileSync(path.join(fromHome, `${s.id}.state.json`), JSON.stringify({ version: 1, id: s.id, status: 'waiting' }));

  expect(moveSessionToProject(fromHome, s.id, root, '/Users/me/to', 'tok-me', alive)).toBe('moved');

  expect(fs.existsSync(path.join(fromHome, `${s.id}.state.json`))).toBe(false);
  expect(JSON.parse(fs.readFileSync(path.join(toHome, `${s.id}.state.json`), 'utf8'))).toMatchObject({ id: s.id, status: 'waiting' });
});

test('moveSessionToProject refuses a held session or this token\'s own, without moving anything', () => {
  const root = tmp();
  const fromHome = projectHome(root, '/Users/me/from');
  const held = session({ id: '2026-09-20T09-00-00-bbbb', project: '/Users/me/from' });
  const mine = session({ id: '2026-09-20T09-00-00-cccc', project: '/Users/me/from' });
  saveSession(fromHome, held);
  saveSession(fromHome, mine);
  acquireLock(fromHome, held.id, 'tok-other', alive);
  acquireLock(fromHome, mine.id, 'tok-me', alive);

  expect(moveSessionToProject(fromHome, held.id, root, '/Users/me/to', 'tok-me', alive)).toBe('held');
  expect(fs.existsSync(path.join(fromHome, `${held.id}.json`))).toBe(true);
  expect(JSON.parse(fs.readFileSync(lockPath(fromHome, held.id), 'utf8')).token).toBe('tok-other');

  expect(moveSessionToProject(fromHome, mine.id, root, '/Users/me/to', 'tok-me', alive)).toBe('ours');
  expect(fs.existsSync(path.join(fromHome, `${mine.id}.json`))).toBe(true);
  expect(fs.existsSync(lockPath(fromHome, mine.id))).toBe(true); // this chat's own lock is left in place
});

test('moveSessionToProject refuses when already in that project, and when the destination already holds a file, never overwriting it', () => {
  const root = tmp();
  const fromHome = projectHome(root, '/Users/me/from');
  const toHome = projectHome(root, '/Users/me/to');
  const s = session({ id: '2026-09-20T09-00-00-dddd', project: '/Users/me/from' });
  saveSession(fromHome, s);
  expect(moveSessionToProject(fromHome, s.id, root, '/Users/me/from', 'tok-me', alive)).toBe('here');
  expect(fs.existsSync(lockPath(fromHome, s.id))).toBe(false); // released after a refusal too

  const clash = session({ id: s.id, project: '/Users/me/to', title: 'already there' });
  saveSession(toHome, clash);
  expect(moveSessionToProject(fromHome, s.id, root, '/Users/me/to', 'tok-me', alive)).toBe('exists');
  expect(loadSession(toHome, s.id)!.title).toBe('already there'); // untouched
  expect(fs.existsSync(path.join(fromHome, `${s.id}.json`))).toBe(true); // the source is untouched too
});

// A crash between step 2 (journal/.sub already at the destination) and step 3 (the
// state file's own rename) is simulated directly on disk — not by killing a real
// process — since that is exactly the window the fix closes: at every instant there
// is exactly one `.json` for this id, findable, and a retry completes the move rather
// than refusing it or leaving it stuck.
test('moveSessionToProject resumes a move a crash left half-finished, between the journal/.sub step and the state file\'s own rename', () => {
  const root = tmp();
  const fromHome = projectHome(root, '/Users/me/from');
  const toHome = projectHome(root, '/Users/me/to');
  const s = session({ id: '2026-09-21T09-00-00-eeee', project: '/Users/me/from', title: 'crash test' });
  saveSession(fromHome, s);
  fs.writeFileSync(journalPath(fromHome, s.id), '{"t":"start"}\n');
  fs.mkdirSync(path.join(fromHome, `${s.id}.sub`));
  fs.writeFileSync(path.join(fromHome, `${s.id}.sub`, 'a.bin'), 'x');

  // Simulate exactly what the function's own steps 1 and 2 leave behind, without ever
  // calling it — the crash this stands in for happened between them and step 3.
  const raw = JSON.parse(fs.readFileSync(path.join(fromHome, `${s.id}.json`), 'utf8'));
  fs.writeFileSync(path.join(fromHome, `${s.id}.tmp`), JSON.stringify({ ...raw, project: '/Users/me/to' }));
  fs.renameSync(path.join(fromHome, `${s.id}.tmp`), path.join(fromHome, `${s.id}.json`)); // step 1, in place
  fs.mkdirSync(toHome, { recursive: true });
  fs.linkSync(journalPath(fromHome, s.id), journalPath(toHome, s.id));
  fs.unlinkSync(journalPath(fromHome, s.id));
  fs.renameSync(path.join(fromHome, `${s.id}.sub`), path.join(toHome, `${s.id}.sub`)); // step 2

  // The invariant at the simulated crash point: exactly one `.json` for this id, whole
  // (parseable, already carrying the new project), at the source — never two, never
  // none. No lock either: nothing here ever called the function.
  expect(fs.existsSync(path.join(fromHome, `${s.id}.json`))).toBe(true);
  expect(fs.existsSync(path.join(toHome, `${s.id}.json`))).toBe(false);
  expect(JSON.parse(fs.readFileSync(path.join(fromHome, `${s.id}.json`), 'utf8')).project).toBe('/Users/me/to');
  expect(fs.existsSync(lockPath(fromHome, s.id))).toBe(false);

  // The retry: a fresh call, same arguments, resumes rather than re-copying the
  // journal/.sub (already there) or refusing the move as `exists`/`here`.
  expect(moveSessionToProject(fromHome, s.id, root, '/Users/me/to', 'tok-me', alive)).toBe('moved');
  expect(fs.existsSync(path.join(fromHome, `${s.id}.json`))).toBe(false);
  expect(fs.existsSync(lockPath(fromHome, s.id))).toBe(false);
  const after = loadSession(toHome, s.id)!;
  expect(after.title).toBe('crash test');
  expect(after.project).toBe('/Users/me/to');
  expect(fs.readFileSync(journalPath(toHome, s.id), 'utf8')).toBe('{"t":"start"}\n');
  expect(fs.readFileSync(path.join(toHome, `${s.id}.sub`, 'a.bin'), 'utf8')).toBe('x');
});

test('projectOf: the nearest git root inside the innermost root, else that root; outside every root the nearest git root; else none — by real path', () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'proj-')));
  // A workspace root holding several repositories: each is a project of its own.
  const workspace = path.join(base, 'work');
  const repoA = path.join(workspace, 'a');
  const repoB = path.join(workspace, 'b');
  const notes = path.join(workspace, 'notes');
  for (const d of [path.join(repoA, 'src', 'deep'), repoB, notes]) fs.mkdirSync(d, { recursive: true });
  fs.mkdirSync(path.join(repoA, '.git'));
  fs.writeFileSync(path.join(repoB, '.git'), 'gitdir: elsewhere\n'); // a worktree: `.git` is a file
  expect(projectOf(path.join(repoA, 'src', 'deep'), [workspace])).toBe(repoA);
  expect(projectOf(repoB, [workspace])).toBe(repoB);
  // No repository between the root and the directory: the root.
  expect(projectOf(notes, [workspace])).toBe(workspace);
  expect(projectOf(workspace, [workspace])).toBe(workspace);
  // A repository ABOVE the root is not inside it: the root wins.
  const outerRepo = path.join(base, 'outer');
  const innerRoot = path.join(outerRepo, 'sub');
  fs.mkdirSync(path.join(innerRoot, 'x'), { recursive: true });
  fs.mkdirSync(path.join(outerRepo, '.git'));
  expect(projectOf(path.join(innerRoot, 'x'), [innerRoot])).toBe(innerRoot);
  // The innermost root counts: a root inside a repository inside a root.
  expect(projectOf(path.join(repoA, 'src'), [workspace, path.join(repoA, 'src')])).toBe(path.join(repoA, 'src'));
  // Outside every root: the nearest git root.
  expect(projectOf(path.join(repoA, 'src'), [notes])).toBe(repoA);
  // A link into a root is read by its real path.
  const link = path.join(base, 'link');
  fs.symlinkSync(repoB, link);
  expect(projectOf(link, [workspace])).toBe(repoB);
  expect(projectOf(path.join(base, 'loose'), [], () => null)).toBeNull();
  expect(projectOf(notes, [workspace], () => null)).toBe(workspace);
});

test('projectHome mirrors the project path under the sessions directory; no project is the top level', () => {
  expect(projectHome('/s', '/Users/me/Developer/app')).toBe(path.join('/s', 'Users', 'me', 'Developer', 'app'));
  expect(projectHome('/s', null)).toBe('/s');
});

test('a session saved under its project is listed from the root with its directory and project; a flat legacy file still loads and stays put', () => {
  const root = tmp();
  const home = projectHome(root, '/Users/me/app');
  const mine = session({ id: '2026-09-21T09-00-00-aaaa', updatedAt: '2026-09-21T09:00:00.000Z', project: '/Users/me/app' });
  saveSession(home, mine);
  expect(fs.existsSync(path.join(root, 'Users', 'me', 'app', `${mine.id}.json`))).toBe(true);
  expect(loadSession(home, mine.id)!.project).toBe('/Users/me/app');
  const legacy = session({ id: '2026-09-20T09-00-00-bbbb', updatedAt: '2026-09-20T09:00:00.000Z' });
  saveSession(root, legacy);
  const list = listSessions(root);
  expect(list.map((s) => [s.id, s.dir, s.project])).toEqual([[mine.id, home, '/Users/me/app'], [legacy.id, root, null]]);
  const rows = sessionRows(root, 'tok');
  expect(rows.map((r) => [r.id, r.dir, r.project])).toEqual([[mine.id, home, '/Users/me/app'], [legacy.id, root, null]]);
  expect(fs.existsSync(path.join(root, `${legacy.id}.json`))).toBe(true); // read where it is, never moved
});

test("/resume numbers the newest session of the current project and never another project's", () => {
  const root = tmp();
  const a = (id: string, at: string, project: string | null) => {
    const s = session({ id, updatedAt: at, project });
    saveSession(projectHome(root, project), s);
    return s;
  };
  const appOld = a('2026-09-20T09-00-00-aaaa', '2026-09-20T09:00:00.000Z', '/p/app');
  const other = a('2026-09-22T09-00-00-bbbb', '2026-09-22T09:00:00.000Z', '/p/other');
  const loose = a('2026-09-23T09-00-00-cccc', '2026-09-23T09:00:00.000Z', null);
  const ids = (project: string | null) => projectSessions(listSessions(root), project).map((s) => s.id);
  expect(ids('/p/app')).toEqual([appOld.id]);
  expect(ids('/p/other')).toEqual([other.id]);
  expect(ids('/p/none')).toEqual([]); // nothing of its own: /resume lists none
  expect(ids(null)).toEqual([loose.id]); // no project is a project of its own
  // A cleared session keeps its row — the picker's status speaks for it.
  closeSession(projectHome(root, '/p/app'), appOld.id);
  expect(ids('/p/app')).toEqual([appOld.id]);
});

test("/resume and the start note skip an archived session of this project", () => {
  const root = tmp();
  const home = projectHome(root, '/p/app');
  const live = session({ id: '2026-09-20T09-00-00-aaaa', updatedAt: '2026-09-20T09:00:00.000Z', project: '/p/app' });
  const put = session({ id: '2026-09-22T09-00-00-bbbb', updatedAt: '2026-09-22T09:00:00.000Z', project: '/p/app' });
  saveSession(home, live);
  saveSession(home, put);
  // The list carries `archived: true`, a row the moment it was archived: either way the
  // session has no journals to resume into, so neither list offers it.
  expect(archiveSession(home, put.id, 'tok-me', alive)).toBe('archived');
  expect(projectSessions(listSessions(root), '/p/app').map((s) => s.id)).toEqual([live.id]);
  expect(projectSessions(sessionRows(root, 'tok'), '/p/app').map((r) => r.id)).toEqual([live.id]);
  // Unarchived, its journals are back and so is its place on both lists, newest first.
  expect(unarchiveSession(home, put.id, 'tok-me', alive)).toBe('unarchived');
  expect(projectSessions(listSessions(root), '/p/app').map((s) => s.id)).toEqual([put.id, live.id]);
  expect(projectSessions(sessionRows(root, 'tok'), '/p/app').map((r) => r.id)).toEqual([put.id, live.id]);
});

test('a prune or a delete removes a mirror directory it leaves empty, never the sessions directory itself', () => {
  const root = tmp();
  const home = projectHome(root, '/p/app');
  saveSession(home, session({ id: '2026-09-01T09-00-00-0001', updatedAt: '2026-09-01T09:00:00.000Z', project: '/p/app' }));
  saveSession(projectHome(root, '/p/other'), session({ id: '2026-09-01T09-00-00-0002', updatedAt: '2026-09-01T09:00:00.000Z', project: '/p/other' }));
  expect(pruneSessions(root, 0)).toBe(2);
  expect(fs.existsSync(path.join(root, 'p'))).toBe(false);
  expect(fs.existsSync(root)).toBe(true);
  saveSession(home, session({ id: '2026-09-02T09-00-00-0003', project: '/p/app' }));
  fs.writeFileSync(path.join(root, 'p', 'keep.txt'), 'not ours to remove');
  expect(removeSession(home, '2026-09-02T09-00-00-0003', 'tok')).toBe('deleted');
  dropEmptyDirs(home, root);
  expect(fs.existsSync(path.join(root, 'p', 'app'))).toBe(false);
  expect(fs.existsSync(path.join(root, 'p'))).toBe(true); // not empty: kept
  dropEmptyDirs(root, root);
  expect(fs.existsSync(root)).toBe(true);
});

test('KEEP_SESSIONS counts per project; the top level counts as one project', () => {
  const root = tmp();
  for (const project of ['/p/app', '/p/other', null]) {
    for (let d = 1; d <= 4; d++) {
      saveSession(projectHome(root, project), session({ id: `2026-09-0${d}T09-00-00-${project ? project.length : 0}00${d}`, updatedAt: `2026-09-0${d}T09:00:00.000Z`, project }));
    }
  }
  expect(pruneSessions(root, 2)).toBe(6);
  const left = listSessions(root);
  for (const project of ['/p/app', '/p/other', null]) expect(left.filter((s) => s.project === project).map((s) => s.updatedAt)).toEqual(['2026-09-04T09:00:00.000Z', '2026-09-03T09:00:00.000Z']);
});

test('pruneSessions sweeps an orphan lock under a project directory too', () => {
  const root = tmp();
  const home = projectHome(root, '/p/app');
  fs.mkdirSync(home, { recursive: true });
  const orphan = newSessionId();
  const dead = spawnSync('true');
  fs.writeFileSync(lockPath(home, orphan), JSON.stringify({ pid: dead.pid, host: os.hostname(), token: 't', at: new Date().toISOString() }), { mode: 0o600 });
  pruneSessions(root, 50);
  expect(fs.existsSync(lockPath(home, orphan))).toBe(false);
});

test('the tree walk follows no link out of the sessions directory', () => {
  const root = tmp();
  const elsewhere = tmp();
  saveSession(elsewhere, session({ id: '2026-09-21T09-00-00-eeee' }));
  fs.mkdirSync(root, { recursive: true });
  fs.symlinkSync(elsewhere, path.join(root, 'link'));
  expect(listSessions(root)).toEqual([]);
});

// ─── a status per session ─────────────────────────────────────────────────────

test('sessionRows says whose a session is and whether its answer was seen: held, done, idle', () => {
  const root = tmp();
  const answered = { answeredAt: '2026-09-21T10:00:05.000Z' };
  const unseen = session({ id: '2026-09-21T09-00-00-aaaa', ...answered, seenAt: '2026-09-21T10:00:00.000Z' });
  const neverSeen = session({ id: '2026-09-21T09-00-00-bbbb', ...answered });
  const seen = session({ id: '2026-09-21T09-00-00-cccc', ...answered, seenAt: '2026-09-21T10:00:05.000Z' });
  // Asked again since: the last message is the person's, not an answer.
  const askedSince = session({ id: '2026-09-21T09-00-00-dddd', ...answered, messages: [...session().messages, { role: 'user', content: 'и ещё?' }] });
  const held = session({ id: '2026-09-21T09-00-00-eeee', ...answered });
  const old = session({ id: '2026-09-21T09-00-00-ffff' }); // saved before statuses: no times at all
  for (const s of [unseen, neverSeen, seen, askedSince, held, old]) saveSession(root, s);
  acquireLock(root, held.id, 'tok-other', alive);
  const status = Object.fromEntries(sessionRows(root, 'tok-me', alive).map((r) => [r.id, r.status]));
  expect(status).toEqual({ [unseen.id]: 'done', [neverSeen.id]: 'done', [seen.id]: 'idle', [askedSince.id]: 'idle', [held.id]: 'held', [old.id]: 'idle' });
  expect(loadSession(root, unseen.id)).toMatchObject({ answeredAt: answered.answeredAt, seenAt: '2026-09-21T10:00:00.000Z' });
});

test('unseenAnswer: an answer is unseen while it is the last message and came after the last look', () => {
  const msgs = [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }, { role: 'note', content: 'n' }, { role: 'view', views: [] }];
  expect(unseenAnswer(msgs, '2026-09-21T10:00:05.000Z', '')).toBe(true);
  expect(unseenAnswer(msgs, '2026-09-21T10:00:05.000Z', '2026-09-21T10:00:04.000Z')).toBe(true);
  expect(unseenAnswer(msgs, '2026-09-21T10:00:05.000Z', '2026-09-21T10:00:05.000Z')).toBe(false);
  expect(unseenAnswer(msgs, '', '')).toBe(false);
  expect(unseenAnswer([...msgs, { role: 'shell', command: 'ls', content: '' }], '2026-09-21T10:00:05.000Z', '')).toBe(false);
});

test('nothing a session file holds keeps a known secret — a tool call\'s arguments, a tool round\'s text', async () => {
  const { buildSecretSet, setActiveSecrets } = await import('../secrets.ts');
  const token = 'session-secret-value-000123';
  setActiveSecrets(buildSecretSet({}, { WIKI_TOKEN: token }));
  try {
    const dir = tmp();
    const s = session({ api: [
      { role: 'user', content: 'call it' },
      { role: 'assistant', content: `Next: curl with ${token}`, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command: `curl -H "Authorization: Bearer ${token}" x` }) } }] },
    ] as never });
    saveSession(dir, s);
    const text = fs.readFileSync(path.join(dir, `${s.id}.json`), 'utf8');
    expect(text).not.toContain(token);
    expect(text).toContain('‹secret WIKI_TOKEN›');
  } finally {
    setActiveSecrets(null);
  }
});

test('unseenAnswer: a background result that is the last message is unseen like an answer', () => {
  const msgs = [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }, { role: 'bg', content: 'job finished:\nr' }, { role: 'note', content: 'n' }];
  expect(unseenAnswer(msgs, '2026-09-21T10:00:05.000Z', '2026-09-21T10:00:04.000Z')).toBe(true);
  expect(unseenAnswer(msgs, '2026-09-21T10:00:05.000Z', '2026-09-21T10:00:05.000Z')).toBe(false);
  expect(unseenAnswer([...msgs, { role: 'user', content: 'next' }], '2026-09-21T10:00:05.000Z', '')).toBe(false);
});

// ─── a session's .sub directory goes where the session goes ─────────────────────

let subSeq = 0;
const subTmp = () => {
  const root = path.join(os.tmpdir(), `fa-sub-${process.pid}-${subSeq++}`);
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  return root;
};
// The first line of a subagent's journal: it names the session it belongs to as its `root`.
const subStart = (root: string, id = '2026-09-21T09-00-01-bbbb') => `${JSON.stringify({ t: 'start', id, parent: root, root, label: 'x', by: 'person' })}\n`;
const subOf = (dir: string, id: string, files: Record<string, string> = { '2026-09-21T09-00-01-bbbb.log.jsonl': subStart(id) }) => {
  const sub = path.join(dir, `${id}.sub`);
  fs.mkdirSync(sub, { recursive: true });
  for (const [n, body] of Object.entries(files)) fs.writeFileSync(path.join(sub, n), body);
  return sub;
};
const DAY = 24 * 60 * 60 * 1000;

test('a .sub directory is no part of the tree: a journal-shaped file in it is neither a session nor swept on its own', () => {
  const root = subTmp();
  const s = session({ id: '2026-09-21T09-00-00-aaaa' });
  saveSession(root, s);
  fs.writeFileSync(journalPath(root, s.id), '{"t":"start"}\n');
  const sub = subOf(root, s.id, { '2026-09-21T09-00-01-bbbb.log.jsonl': subStart(s.id), '2026-09-21T09-00-02-cccc.json': '{}' });
  const old = new Date(Date.now() - 100 * DAY);
  fs.utimesSync(path.join(sub, '2026-09-21T09-00-01-bbbb.log.jsonl'), old, old);
  expect(sweepJournals(root, 30)).toBe(0); // the session's own journal is fresh
  expect(fs.existsSync(path.join(sub, '2026-09-21T09-00-01-bbbb.log.jsonl'))).toBe(true);
  expect(listSessions(root).map((x) => x.id)).toEqual([s.id]);
  expect(sessionRows(root, 'tok-me', alive).map((x) => x.id)).toEqual([s.id]);
});

test('sweepJournals removes a session\'s .sub with its journal, when the journal is stale', () => {
  const root = subTmp();
  const s = session({ id: '2026-09-21T09-00-00-aaaa' });
  saveSession(root, s);
  fs.writeFileSync(journalPath(root, s.id), '{"t":"start"}\n');
  const sub = subOf(root, s.id);
  const old = new Date(Date.now() - 100 * DAY);
  fs.utimesSync(journalPath(root, s.id), old, old);
  expect(sweepJournals(root, 30)).toBe(1);
  expect(fs.existsSync(sub)).toBe(false);
  expect(loadSession(root, s.id)).not.toBeNull(); // the session stays
});

test('sweepJournals leaves a .sub alone when a live chat holds the session', () => {
  const root = subTmp();
  const s = session({ id: '2026-09-21T09-00-00-aaaa' });
  saveSession(root, s);
  fs.writeFileSync(journalPath(root, s.id), '{"t":"start"}\n');
  const sub = subOf(root, s.id);
  const old = new Date(Date.now() - 100 * DAY);
  fs.utimesSync(journalPath(root, s.id), old, old);
  acquireLock(root, s.id, 'tok-other');
  expect(sweepJournals(root, 30)).toBe(0);
  expect(fs.existsSync(sub)).toBe(true);
  expect(fs.existsSync(journalPath(root, s.id))).toBe(true);
});

test('removeSession takes the .sub with the session, and the project directory is dropped when pruning empties it', () => {
  const root = subTmp();
  const home = projectHome(root, '/Users/me/app');
  const a = session({ id: '2026-09-21T09-00-00-aaaa', project: '/Users/me/app' });
  saveSession(home, a);
  const sub = subOf(home, a.id);
  expect(removeSession(home, a.id, 'tok-me', alive)).toBe('deleted');
  expect(fs.existsSync(sub)).toBe(false);

  const b = session({ id: '2026-09-22T09-00-00-bbbb', project: '/Users/me/app' });
  saveSession(home, b);
  const subB = subOf(home, b.id);
  expect(pruneSessions(root, 0)).toBe(1);
  expect(fs.existsSync(subB)).toBe(false);
  expect(fs.existsSync(home)).toBe(false); // nothing left in it
});

test('removeSession of a held session leaves its .sub', () => {
  const root = subTmp();
  const a = session({ id: '2026-09-21T09-00-00-aaaa' });
  saveSession(root, a);
  const sub = subOf(root, a.id);
  acquireLock(root, a.id, 'tok-other', alive);
  expect(removeSession(root, a.id, 'tok-me', alive)).toBe('held');
  expect(fs.existsSync(sub)).toBe(true);
});

test('pruneSessions removes an orphan .sub, keeps one beside a state file or a journal, and keeps one whose lock is held', () => {
  const root = subTmp();
  const orphan = '2026-09-20T09-00-00-aaaa';
  const withJournal = '2026-09-20T09-00-00-bbbb';
  const withState = session({ id: '2026-09-20T09-00-00-cccc' });
  const held = '2026-09-20T09-00-00-dddd';
  subOf(root, orphan);
  fs.writeFileSync(journalPath(root, withJournal), '{"t":"start"}\n');
  subOf(root, withJournal);
  saveSession(root, withState);
  subOf(root, withState.id);
  subOf(root, held);
  acquireLock(root, held, 'tok-other');
  pruneSessions(root, 50);
  expect(fs.existsSync(path.join(root, `${orphan}.sub`))).toBe(false);
  expect(fs.existsSync(path.join(root, `${withJournal}.sub`))).toBe(true);
  expect(fs.existsSync(path.join(root, `${withState.id}.sub`))).toBe(true);
  expect(fs.existsSync(path.join(root, `${held}.sub`))).toBe(true);
});

test('an orphan .sub in a project directory goes and the directory with it', () => {
  const root = subTmp();
  const home = projectHome(root, '/Users/me/app');
  subOf(home, '2026-09-20T09-00-00-aaaa');
  pruneSessions(root, 50);
  expect(fs.existsSync(home)).toBe(false);
});

test('a .sub that is a link is unlinked, never followed', () => {
  const root = subTmp();
  const outside = subTmp();
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'x');
  const id = '2026-09-20T09-00-00-aaaa';
  fs.symlinkSync(outside, path.join(root, `${id}.sub`));
  pruneSessions(root, 50);
  expect(fs.existsSync(path.join(root, `${id}.sub`))).toBe(false);
  expect(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8')).toBe('x');

  const s = session({ id: '2026-09-21T09-00-00-bbbb' });
  saveSession(root, s);
  fs.symlinkSync(outside, path.join(root, `${s.id}.sub`));
  expect(removeSession(root, s.id, 'tok-me', alive)).toBe('deleted');
  expect(fs.lstatSync(outside).isDirectory()).toBe(true);
  expect(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8')).toBe('x');
});

test('a link inside a .sub is unlinked with it, its target left', () => {
  const root = subTmp();
  const outside = subTmp();
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'x');
  const s = session({ id: '2026-09-21T09-00-00-bbbb' });
  saveSession(root, s);
  const sub = subOf(root, s.id);
  fs.symlinkSync(outside, path.join(sub, 'link'));
  expect(removeSession(root, s.id, 'tok-me', alive)).toBe('deleted');
  expect(fs.existsSync(sub)).toBe(false);
  expect(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8')).toBe('x');
});

// ─── what is a .sub is decided by its content, not its name ──────────────────────

test('a project directory named like a session\'s .sub is walked, listed and kept: its journals do not name it as their root', () => {
  const root = subTmp();
  const name = '2026-01-01T00-00-00-abcd.sub';
  const home = path.join(root, name);
  const s = session({ id: '2026-09-21T09-00-00-aaaa' });
  saveSession(home, s);
  fs.writeFileSync(journalPath(home, s.id), '{"t":"start","id":"2026-09-21T09-00-00-aaaa"}\n');
  expect(listSessions(root).map((x) => ({ id: x.id, dir: x.dir }))).toEqual([{ id: s.id, dir: home }]);
  pruneSessions(root, 50);
  expect(loadSession(home, s.id)).not.toBeNull();
  expect(fs.existsSync(journalPath(home, s.id))).toBe(true);
  // A journal in it that names another session as its root does not make it a `.sub` either.
  const other = '2026-01-02T00-00-00-abce';
  subOf(root, other, { '2026-09-21T09-00-01-bbbb.log.jsonl': subStart('2026-01-02T00-00-00-ffff') });
  pruneSessions(root, 50);
  expect(fs.existsSync(path.join(root, `${other}.sub`))).toBe(true);
});

test('a real orphan .sub still goes, an empty one with it, and one holding a subdirectory is an ordinary directory', () => {
  const root = subTmp();
  const orphan = '2026-09-20T09-00-00-aaaa';
  const empty = '2026-09-20T09-00-00-bbbb';
  const nested = '2026-09-20T09-00-00-cccc';
  subOf(root, orphan);
  fs.mkdirSync(path.join(root, `${empty}.sub`));
  const nestedDir = path.join(root, `${nested}.sub`, 'inner');
  const s = session({ id: '2026-09-21T09-00-00-dddd' });
  saveSession(nestedDir, s);
  subOf(root, nested, { '2026-09-21T09-00-01-bbbb.log.jsonl': subStart(nested) });
  expect(listSessions(root).map((x) => x.id)).toEqual([s.id]);
  pruneSessions(root, 50);
  expect(fs.existsSync(path.join(root, `${orphan}.sub`))).toBe(false);
  expect(fs.existsSync(path.join(root, `${empty}.sub`))).toBe(false);
  expect(loadSession(nestedDir, s.id)).not.toBeNull();
});

test('only the first line of each journal is read to decide', () => {
  const root = subTmp();
  const id = '2026-09-20T09-00-00-aaaa';
  // A first line over the bound is unreadable as one, so the directory is not a `.sub`.
  subOf(root, id, { '2026-09-21T09-00-01-bbbb.log.jsonl': `{"root":"${id}","pad":"${'x'.repeat(70 * 1024)}"}\n` });
  pruneSessions(root, 50);
  expect(fs.existsSync(path.join(root, `${id}.sub`))).toBe(true);
  // A file whose later lines are not JSON is still a journal of that session.
  const ok = '2026-09-20T09-00-00-bbbb';
  subOf(root, ok, { '2026-09-21T09-00-01-bbbb.log.jsonl': `${subStart(ok)}not json\n` });
  pruneSessions(root, 50);
  expect(fs.existsSync(path.join(root, `${ok}.sub`))).toBe(false);
});

test('a project directory named like a .sub whose sessions have no journal is walked, listed and kept', () => {
  const root = subTmp();
  const home = path.join(root, '2026-01-01T00-00-00-abcd.sub');
  const s = session({ id: '2026-09-21T09-00-00-aaaa' });
  saveSession(home, s);
  expect(listSessions(root).map((x) => x.id)).toEqual([s.id]);
  pruneSessions(root, 50);
  expect(loadSession(home, s.id)).not.toBeNull();
  // A directory of the name holding only a file that is no journal is not a `.sub` either.
  const notes = path.join(root, '2026-01-03T00-00-00-abcd.sub');
  fs.mkdirSync(notes);
  fs.writeFileSync(path.join(notes, 'notes.txt'), 'x');
  pruneSessions(root, 50);
  expect(fs.readFileSync(path.join(notes, 'notes.txt'), 'utf8')).toBe('x');
});

test('a project directory named like a .sub keeps its sessions after the retention sweep removed their journals', () => {
  const root = subTmp();
  const home = path.join(root, '2026-01-01T00-00-00-abcd.sub');
  const s = session({ id: '2026-09-21T09-00-00-aaaa' });
  saveSession(home, s);
  const jrnl = journalPath(home, s.id);
  fs.writeFileSync(jrnl, `{"t":"start","id":"${s.id}"}\n`);
  const old = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
  fs.utimesSync(jrnl, old, old);
  for (let start = 0; start < 2; start++) {
    pruneSessions(root, 50);
    sweepJournals(root, 30);
  }
  expect(fs.existsSync(jrnl)).toBe(false);
  expect(loadSession(home, s.id)).not.toBeNull();
  expect(listSessions(root).map((x) => x.id)).toEqual([s.id]);
});

test('a .sub beside its session is that session\'s whatever it holds: nothing in it is swept on its own', () => {
  const root = subTmp();
  const s = session({ id: '2026-09-21T09-00-00-aaaa' });
  saveSession(root, s);
  fs.writeFileSync(journalPath(root, s.id), `{"t":"start","id":"${s.id}"}\n`);
  const child = '2026-09-21T09-00-01-bbbb.log.jsonl';
  const sub = subOf(root, s.id, { [child]: subStart(s.id), '2026-09-21T09-00-02-cccc.log.jsonl': '', 'stray.txt': 'x' });
  fs.mkdirSync(path.join(sub, 'inner'));
  const old = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
  fs.utimesSync(path.join(sub, child), old, old);
  expect(sweepJournals(root, 30)).toBe(0);
  pruneSessions(root, 50);
  expect(fs.existsSync(path.join(sub, child))).toBe(true);
  expect(fs.readdirSync(sub).filter((n) => n.endsWith('.lock'))).toEqual([]);
});

test('a .sub with nothing beside it whose journal opens with a line that does not parse is left alone', () => {
  const root = subTmp();
  const id = '2026-09-20T09-00-00-aaaa';
  subOf(root, id, { '2026-09-21T09-00-01-bbbb.log.jsonl': '{"root":"2026-09-20T09-00-00-aaaa"\n' });
  pruneSessions(root, 50);
  expect(fs.existsSync(path.join(root, `${id}.sub`))).toBe(true);
});

test('deleteSession with an id that is not one leaves the directory it would name alone', () => {
  const root = subTmp();
  const dir = path.join(root, 'home');
  fs.mkdirSync(dir);
  const outside = path.join(root, 'x.sub');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'x');
  const odd = path.join(dir, 'abc.sub');
  fs.mkdirSync(odd);
  deleteSession(dir, '../x');
  deleteSession(dir, 'abc');
  expect(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8')).toBe('x');
  expect(fs.existsSync(odd)).toBe(true);
});

test('sweepJournals keeps the .sub when the journal cannot be removed', () => {
  const root = subTmp();
  const s = session({ id: '2026-09-21T09-00-00-aaaa' });
  saveSession(root, s);
  fs.writeFileSync(journalPath(root, s.id), '{"t":"start"}\n');
  const sub = subOf(root, s.id);
  const old = new Date(Date.now() - 100 * DAY);
  fs.utimesSync(journalPath(root, s.id), old, old);
  const real = fs.unlinkSync;
  const spy = spyOn(fs, 'unlinkSync').mockImplementation(((p: fs.PathLike) => {
    if (String(p).endsWith('.log.jsonl')) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
    return real(p);
  }) as typeof fs.unlinkSync);
  try { expect(sweepJournals(root, 30)).toBe(0); } finally { spy.mockRestore(); }
  expect(fs.existsSync(sub)).toBe(true);
  expect(fs.existsSync(journalPath(root, s.id))).toBe(true);
});

test('a session with a .sub and no journal moves its .sub only after the state file; with a journal, right after it', () => {
  for (const withJournal of [false, true]) {
    const root = subTmp();
    const fromHome = projectHome(root, '/Users/me/from');
    const toHome = projectHome(root, '/Users/me/to');
    const s = session({ id: '2026-09-21T09-00-00-aaaa', project: '/Users/me/from' });
    saveSession(fromHome, s);
    if (withJournal) fs.writeFileSync(journalPath(fromHome, s.id), '{"t":"start"}\n');
    subOf(fromHome, s.id);
    const real = fs.renameSync;
    // What lies beside the destination `.sub` at the moment it appears.
    const seen: { state: boolean; journal: boolean }[] = [];
    const spy = spyOn(fs, 'renameSync').mockImplementation(((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === path.join(toHome, `${s.id}.sub`)) seen.push({ state: fs.existsSync(path.join(toHome, `${s.id}.json`)), journal: fs.existsSync(journalPath(toHome, s.id)) });
      return real(from, to);
    }) as typeof fs.renameSync);
    try { expect(moveSessionToProject(fromHome, s.id, root, '/Users/me/to', 'tok-me', alive)).toBe('moved'); } finally { spy.mockRestore(); }
    expect(seen).toEqual([withJournal ? { state: false, journal: true } : { state: true, journal: false }]);
    expect(fs.existsSync(path.join(toHome, `${s.id}.sub`))).toBe(true);
    expect(fs.existsSync(path.join(fromHome, `${s.id}.sub`))).toBe(false);
    expect(loadSession(toHome, s.id)).not.toBeNull();
  }
});

test('a saved and reopened session keeps when each turn ended, and its quiet line shows it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-ended-'));
  const endedAt = new Date(2026, 10, 27, 14, 32).getTime();
  const s = session({ messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a', duration: 5000, endedAt }] });
  saveSession(dir, s);
  const back = loadSession(dir, s.id)!;
  expect(back.messages[1]!.endedAt).toBe(endedAt);
  const meta = chatRows(back.messages as never, { wrap: 60, folds: { open: false, except: new Set() }, viewLines: 20, notes: 'step', detailsKey: '^o', renderers: {}, now: new Date(2026, 10, 28, 18, 0).getTime(), palette: {} }).find((r) => r.meta)!;
  expect(meta.endedLabel).toBe('27 Nov 14:32');
});

// ─── archive ──────────────────────────────────────────────────────────────────

test('archiveSession compresses the journal and the .sub journals in place, keeps rev/updatedAt/messages and adds archivedAt last', () => {
  const dir = tmp();
  const s = session({ id: '2026-09-21T09-00-00-aaaa', title: 'to archive' });
  saveSession(dir, s);
  const journal = '{"t":"start"}\n{"t":"user","text":"привет"}\n';
  const childJournal = subStart(s.id);
  fs.writeFileSync(journalPath(dir, s.id), journal);
  fs.mkdirSync(path.join(dir, `${s.id}.sub`), { recursive: true });
  fs.writeFileSync(path.join(dir, `${s.id}.sub`, '2026-09-21T09-00-01-bbbb.log.jsonl'), childJournal);
  fs.writeFileSync(path.join(dir, `${s.id}.state.json`), '{"version":1}');
  const before = JSON.parse(fs.readFileSync(path.join(dir, `${s.id}.json`), 'utf8'));

  expect(archiveSession(dir, s.id, 'tok-me', alive)).toBe('archived');

  // Each journal has left its plain name and is back, byte for byte, from the `.gz` beside it.
  expect(fs.existsSync(journalPath(dir, s.id))).toBe(false);
  expect(gunzipSync(fs.readFileSync(journalGzPath(dir, s.id))).toString('utf8')).toBe(journal);
  const subGz = path.join(dir, `${s.id}.sub`, '2026-09-21T09-00-01-bbbb.log.jsonl.gz');
  expect(fs.existsSync(path.join(dir, `${s.id}.sub`, '2026-09-21T09-00-01-bbbb.log.jsonl'))).toBe(false);
  expect(gunzipSync(fs.readFileSync(subGz)).toString('utf8')).toBe(childJournal);
  expect(fs.statSync(journalGzPath(dir, s.id)).mode & 0o777).toBe(0o600);
  expect(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([]); // no temp file left
  // The state file keeps every field it held and gains the stamp, written last; the mirror a live chat left goes.
  const after = JSON.parse(fs.readFileSync(path.join(dir, `${s.id}.json`), 'utf8'));
  const { archivedAt, ...rest } = after;
  expect(rest).toEqual(before);
  expect(typeof archivedAt).toBe('string');
  expect(Number.isNaN(Date.parse(archivedAt))).toBe(false);
  expect(Object.keys(after).at(-1)).toBe('archivedAt');
  expect(fs.statSync(path.join(dir, `${s.id}.json`)).mode & 0o777).toBe(0o600);
  expect(fs.existsSync(path.join(dir, `${s.id}.state.json`))).toBe(false);
  expect(fs.existsSync(lockPath(dir, s.id))).toBe(false);
});

test('unarchiveSession puts the journals back byte for byte and drops archivedAt; a session not archived reads not-archived', () => {
  const dir = tmp();
  const s = session({ id: '2026-09-21T09-00-01-aaaa' });
  saveSession(dir, s);
  const journal = '{"t":"start"}\n{"t":"user","text":"hello"}\n';
  const childJournal = subStart(s.id);
  fs.writeFileSync(journalPath(dir, s.id), journal);
  fs.mkdirSync(path.join(dir, `${s.id}.sub`), { recursive: true });
  fs.writeFileSync(path.join(dir, `${s.id}.sub`, '2026-09-21T09-00-02-bbbb.log.jsonl'), childJournal);
  expect(unarchiveSession(dir, s.id, 'tok-me', alive)).toBe('not-archived');
  expect(archiveSession(dir, s.id, 'tok-me', alive)).toBe('archived');
  const archived = JSON.parse(fs.readFileSync(path.join(dir, `${s.id}.json`), 'utf8'));

  expect(unarchiveSession(dir, s.id, 'tok-me', alive)).toBe('unarchived');

  expect(fs.readFileSync(journalPath(dir, s.id), 'utf8')).toBe(journal);
  expect(fs.existsSync(journalGzPath(dir, s.id))).toBe(false);
  expect(fs.readFileSync(path.join(dir, `${s.id}.sub`, '2026-09-21T09-00-02-bbbb.log.jsonl'), 'utf8')).toBe(childJournal);
  expect(fs.existsSync(path.join(dir, `${s.id}.sub`, '2026-09-21T09-00-02-bbbb.log.jsonl.gz'))).toBe(false);
  const back = JSON.parse(fs.readFileSync(path.join(dir, `${s.id}.json`), 'utf8'));
  const { archivedAt: _stamp, ...rest } = archived;
  expect(back).toEqual(rest);
  expect(loadSession(dir, s.id)!.archivedAt).toBeUndefined();
  expect(listSessions(dir).map((x) => ({ id: x.id, archived: x.archived }))).toEqual([{ id: s.id, archived: false }]);
  expect(fs.existsSync(lockPath(dir, s.id))).toBe(false);
  expect(unarchiveSession(dir, s.id, 'tok-me', alive)).toBe('not-archived');
});

test('listSessions and sessionRows say when a session is archived, and the row carries the moment', () => {
  const dir = tmp();
  const active = session({ id: '2026-09-21T09-00-00-aaaa', updatedAt: '2026-09-21T10:00:00.000Z' });
  const archived = session({ id: '2026-09-20T09-00-00-bbbb', updatedAt: '2026-09-20T10:00:00.000Z' });
  for (const s of [active, archived]) saveSession(dir, s);
  expect(archiveSession(dir, archived.id, 'tok-me', alive)).toBe('archived');
  const stamp = JSON.parse(fs.readFileSync(path.join(dir, `${archived.id}.json`), 'utf8')).archivedAt;
  expect(listSessions(dir).map((x) => [x.id, x.archived])).toEqual([[active.id, false], [archived.id, true]]);
  const rows = sessionRows(dir, 'tok-me', alive);
  expect(rows.find((r) => r.id === archived.id)!.archived).toBe(stamp);
  expect('archived' in rows.find((r) => r.id === active.id)!).toBe(false);
  expect(loadSession(dir, archived.id)!.archivedAt).toBe(stamp);
});

test('archiveSession refuses a held session, this token\'s own and a missing one; a second archive writes nothing', () => {
  const dir = tmp();
  const held = session({ id: '2026-09-20T09-00-00-bbbb' });
  const mine = session({ id: '2026-09-20T09-00-00-cccc' });
  const idle = session({ id: '2026-09-20T09-00-00-dddd' });
  for (const s of [held, mine, idle]) saveSession(dir, s);
  fs.writeFileSync(journalPath(dir, held.id), '{"t":"start"}\n');
  acquireLock(dir, held.id, 'tok-other', alive);
  acquireLock(dir, mine.id, 'tok-me', alive);

  expect(archiveSession(dir, held.id, 'tok-me', alive)).toBe('held');
  expect(fs.existsSync(journalPath(dir, held.id))).toBe(true);
  expect(loadSession(dir, held.id)!.archivedAt).toBeUndefined();
  expect(JSON.parse(fs.readFileSync(lockPath(dir, held.id), 'utf8')).token).toBe('tok-other');

  expect(archiveSession(dir, mine.id, 'tok-me', alive)).toBe('ours');
  expect(loadSession(dir, mine.id)!.archivedAt).toBeUndefined();
  expect(fs.existsSync(lockPath(dir, mine.id))).toBe(true); // the open chat stays protected

  const gone = newSessionId();
  expect(archiveSession(dir, gone, 'tok-me', alive)).toBe('missing');
  expect(fs.existsSync(lockPath(dir, gone))).toBe(false);

  expect(archiveSession(dir, idle.id, 'tok-me', alive)).toBe('archived');
  const bytes = fs.readFileSync(path.join(dir, `${idle.id}.json`), 'utf8');
  expect(archiveSession(dir, idle.id, 'tok-me', alive)).toBe('archived');
  expect(fs.readFileSync(path.join(dir, `${idle.id}.json`), 'utf8')).toBe(bytes); // written not at all
  expect(fs.existsSync(lockPath(dir, idle.id))).toBe(false);
});

test('unarchiveSession refuses a held session, this token\'s own and a missing one', () => {
  const dir = tmp();
  const held = session({ id: '2026-09-20T09-00-00-bbbb' });
  const mine = session({ id: '2026-09-20T09-00-00-cccc' });
  for (const s of [held, mine]) saveSession(dir, s);
  acquireLock(dir, held.id, 'tok-other', alive);
  acquireLock(dir, mine.id, 'tok-me', alive);
  expect(unarchiveSession(dir, held.id, 'tok-me', alive)).toBe('held');
  expect(unarchiveSession(dir, mine.id, 'tok-me', alive)).toBe('ours');
  const gone = newSessionId();
  expect(unarchiveSession(dir, gone, 'tok-me', alive)).toBe('missing');
  expect(fs.existsSync(lockPath(dir, gone))).toBe(false);
});

test('archiveSession resumes an archive a crash left half-done: a journal already gzipped is skipped', () => {
  const dir = tmp();
  const s = session({ id: '2026-09-21T09-00-00-aaaa' });
  saveSession(dir, s);
  const journal = '{"t":"start"}\n';
  // The crash: the `.gz` landed and the source went, before `archivedAt` was patched.
  fs.writeFileSync(journalGzPath(dir, s.id), gzipSync(Buffer.from(journal)));
  expect(archiveSession(dir, s.id, 'tok-me', alive)).toBe('archived');
  expect(fs.existsSync(journalPath(dir, s.id))).toBe(false);
  expect(gunzipSync(fs.readFileSync(journalGzPath(dir, s.id))).toString('utf8')).toBe(journal);
  expect(typeof JSON.parse(fs.readFileSync(path.join(dir, `${s.id}.json`), 'utf8')).archivedAt).toBe('string');
});

test('pruneSessions never prunes an archived session and counts only active ones toward keep', () => {
  const root = tmp();
  const home = projectHome(root, '/p/app');
  const active = session({ id: '2026-09-04T09-00-00-0001', updatedAt: '2026-09-04T09:00:00.000Z', project: '/p/app' });
  const old1 = session({ id: '2026-09-01T09-00-00-0002', updatedAt: '2026-09-01T09:00:00.000Z', project: '/p/app' });
  const old2 = session({ id: '2026-09-02T09-00-00-0003', updatedAt: '2026-09-02T09:00:00.000Z', project: '/p/app' });
  for (const s of [active, old1, old2]) saveSession(home, s);
  fs.writeFileSync(journalPath(home, old1.id), '{"t":"start"}\n');
  for (const s of [old1, old2]) expect(archiveSession(home, s.id, 'tok-me', alive)).toBe('archived');

  expect(pruneSessions(root, 1)).toBe(0); // one active (kept), two archived (never pruned, never counted)

  const left = listSessions(root);
  expect(left.map((s) => s.id).sort()).toEqual([active.id, old1.id, old2.id].sort());
  expect(left.find((s) => s.id === active.id)!.archived).toBe(false);
  expect(left.filter((s) => s.archived).map((s) => s.id).sort()).toEqual([old1.id, old2.id].sort());
  expect(fs.existsSync(journalGzPath(home, old1.id))).toBe(true);
});

test('a .sub whose journals are archived .gz files is no orphan: pruneSessions leaves it', () => {
  const root = subTmp();
  const s = session({ id: '2026-09-21T09-00-00-aaaa' });
  saveSession(root, s);
  fs.writeFileSync(journalPath(root, s.id), '{"t":"start"}\n');
  const sub = subOf(root, s.id);
  expect(archiveSession(root, s.id, 'tok-me', alive)).toBe('archived');
  expect(fs.existsSync(path.join(sub, '2026-09-21T09-00-01-bbbb.log.jsonl.gz'))).toBe(true);

  expect(pruneSessions(root, 0)).toBe(0);
  expect(fs.existsSync(sub)).toBe(true);
  expect(fs.existsSync(path.join(sub, '2026-09-21T09-00-01-bbbb.log.jsonl.gz'))).toBe(true);
  expect(loadSession(root, s.id)!.archivedAt).toBeDefined();
});

test('an orphan .sub holding only gzipped journals is still that session\'s, and goes', () => {
  const root = subTmp();
  const orphan = '2026-09-20T09-00-00-aaaa';
  fs.mkdirSync(path.join(root, `${orphan}.sub`), { recursive: true });
  fs.writeFileSync(path.join(root, `${orphan}.sub`, '2026-09-21T09-00-01-bbbb.log.jsonl.gz'), gzipSync(Buffer.from(subStart(orphan))));
  pruneSessions(root, 50);
  expect(fs.existsSync(path.join(root, `${orphan}.sub`))).toBe(false);
});

test('moveSessionToProject refuses an archived session and leaves its files where they are', () => {
  const root = tmp();
  const fromHome = projectHome(root, '/Users/me/from');
  const toHome = projectHome(root, '/Users/me/to');
  const s = session({ id: '2026-09-21T09-00-00-aaaa', project: '/Users/me/from' });
  saveSession(fromHome, s);
  fs.writeFileSync(journalPath(fromHome, s.id), '{"t":"start"}\n');
  expect(archiveSession(fromHome, s.id, 'tok-me', alive)).toBe('archived');

  expect(moveSessionToProject(fromHome, s.id, root, '/Users/me/to', 'tok-me', alive)).toBe('archived');
  expect(fs.existsSync(path.join(fromHome, `${s.id}.json`))).toBe(true);
  expect(fs.existsSync(journalGzPath(fromHome, s.id))).toBe(true);
  expect(fs.existsSync(toHome)).toBe(false);
  expect(fs.existsSync(lockPath(fromHome, s.id))).toBe(false); // released after a refusal too
});

test('sweepJournals leaves an archived session\'s gzipped journals and its .sub alone', () => {
  const root = subTmp();
  const s = session({ id: '2026-09-21T09-00-00-aaaa' });
  saveSession(root, s);
  fs.writeFileSync(journalPath(root, s.id), '{"t":"start"}\n');
  const sub = subOf(root, s.id);
  expect(archiveSession(root, s.id, 'tok-me', alive)).toBe('archived');
  const old = new Date(Date.now() - 100 * DAY);
  fs.utimesSync(journalGzPath(root, s.id), old, old);
  expect(sweepJournals(root, 30)).toBe(0);
  expect(fs.existsSync(journalGzPath(root, s.id))).toBe(true);
  expect(fs.existsSync(sub)).toBe(true);
  expect(loadSession(root, s.id)!.archivedAt).toBeDefined();
});

test('removeSession takes an archived session\'s gz journal and its .sub with it', () => {
  const dir = tmp();
  const s = session({ id: '2026-09-21T09-00-00-aaaa' });
  saveSession(dir, s);
  fs.writeFileSync(journalPath(dir, s.id), '{"t":"start"}\n');
  fs.mkdirSync(path.join(dir, `${s.id}.sub`), { recursive: true });
  fs.writeFileSync(path.join(dir, `${s.id}.sub`, '2026-09-21T09-00-01-bbbb.log.jsonl'), subStart(s.id));
  expect(archiveSession(dir, s.id, 'tok-me', alive)).toBe('archived');
  expect(removeSession(dir, s.id, 'tok-me', alive)).toBe('deleted');
  expect(fs.existsSync(journalGzPath(dir, s.id))).toBe(false);
  expect(fs.readdirSync(dir)).toEqual([]);
});

test('a compressed journal bigger than one read is read by its first line: the .sub is that session\'s and goes', () => {
  const root = subTmp();
  const id = '2026-09-20T09-00-00-aaaa';
  // Incompressible tail, so the `.gz` itself runs past the 64 KiB a first line is read from.
  const gz = gzipSync(Buffer.concat([Buffer.from(subStart(id)), Buffer.from(crypto.randomBytes(200 * 1024).toString('base64'))]));
  expect(gz.length).toBeGreaterThan(64 * 1024);
  fs.mkdirSync(path.join(root, `${id}.sub`), { recursive: true });
  fs.writeFileSync(path.join(root, `${id}.sub`, '2026-09-21T09-00-01-bbbb.log.jsonl.gz'), gz);
  pruneSessions(root, 50);
  expect(fs.existsSync(path.join(root, `${id}.sub`))).toBe(false);
});

test('a compressed journal that would inflate huge stays bounded and still reads its first line', () => {
  const root = subTmp();
  const id = '2026-09-20T09-00-00-aaaa';
  // 30 MB of spaces compress to ~30 KiB: one prefix of it inflates past any bound,
  // and the first line sits at the very start of what it yields.
  const gz = gzipSync(Buffer.concat([Buffer.from(subStart(id)), Buffer.alloc(30 * 1024 * 1024, 0x20)]));
  expect(gz.length).toBeLessThan(64 * 1024);
  fs.mkdirSync(path.join(root, `${id}.sub`), { recursive: true });
  fs.writeFileSync(path.join(root, `${id}.sub`, '2026-09-21T09-00-01-bbbb.log.jsonl.gz'), gz);
  const started = Date.now();
  pruneSessions(root, 50);
  expect(Date.now() - started).toBeLessThan(2000);
  expect(fs.existsSync(path.join(root, `${id}.sub`))).toBe(false);
});

test('a compressed journal whose first line runs past the bound is no .sub, and its directory is kept', () => {
  const root = subTmp();
  const id = '2026-09-20T09-00-00-aaaa';
  const gz = gzipSync(Buffer.from(`{"root":"${id}","pad":"${'x'.repeat(300 * 1024)}"}\n`));
  fs.mkdirSync(path.join(root, `${id}.sub`), { recursive: true });
  fs.writeFileSync(path.join(root, `${id}.sub`, '2026-09-21T09-00-01-bbbb.log.jsonl.gz'), gz);
  pruneSessions(root, 50);
  expect(fs.existsSync(path.join(root, `${id}.sub`))).toBe(true);
});

test('a re-archive repairs a journal an interrupted unarchive left plain, writing no stamp', () => {
  const dir = tmp();
  const s = session({ id: '2026-09-21T09-00-00-aaaa' });
  saveSession(dir, s);
  const journal = '{"t":"start"}\n';
  fs.writeFileSync(journalPath(dir, s.id), journal);
  expect(archiveSession(dir, s.id, 'tok-me', alive)).toBe('archived');
  const stamped = fs.readFileSync(path.join(dir, `${s.id}.json`), 'utf8');
  // The crash: unarchive restored the journal and stopped before deleting the stamp.
  fs.writeFileSync(journalPath(dir, s.id), gunzipSync(fs.readFileSync(journalGzPath(dir, s.id))));
  fs.unlinkSync(journalGzPath(dir, s.id));
  expect(archiveSession(dir, s.id, 'tok-me', alive)).toBe('archived');
  expect(fs.existsSync(journalPath(dir, s.id))).toBe(false);
  expect(gunzipSync(fs.readFileSync(journalGzPath(dir, s.id))).toString('utf8')).toBe(journal);
  expect(fs.readFileSync(path.join(dir, `${s.id}.json`), 'utf8')).toBe(stamped); // the stamp is the one it had
});
