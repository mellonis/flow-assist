// The paths a session's files live at, as pure names: the state file's id rule, the
// journal beside it, a subagent's journal and the ownership lock. A module of its own
// so a screen that names a path (a lock in a refusal, `/export`'s journal) never pulls
// the session store — the disk listing and the writes stay in `sessions.ts`.
import path from 'node:path';

// A session's file is named by an id this rule accepts — the shape `newSessionId`
// makes: 2026-09-21T16-05-09-4f2a.
export const SESSION_ID = /^[0-9T-]{19}-[0-9a-f]{4}$/;
export const JOURNAL_EXT = '.log.jsonl';
// The name a journal carries while its session is archived: the same file, compressed
// where it lies (sessions.ts, `archiveSession`), so a journal is named by one of the
// two extensions and never both.
export const JOURNAL_GZ_EXT = '.log.jsonl.gz';

// The session's journal (./journal.ts): beside its state file, never trimmed, removed
// with the session — and before it only when `sessions.journalDays` says so.
export function journalPath(dir: string, id: string): string {
  if (!SESSION_ID.test(id)) throw new Error(`not a session id: ${id}`);
  return path.join(dir, `${id}${JOURNAL_EXT}`);
}

// An archived session's journal: beside the state file, where the plain one lay. Same
// id rule as `journalPath`.
export function journalGzPath(dir: string, id: string): string {
  if (!SESSION_ID.test(id)) throw new Error(`not a session id: ${id}`);
  return path.join(dir, `${id}${JOURNAL_GZ_EXT}`);
}

// A subagent's journal: flat in its root session's `<id>.sub` directory, whatever its
// depth — the tree is in the `parent` fields of the files' first lines.
export function subJournalPath(dir: string, sessionId: string, childId: string): string {
  if (!SESSION_ID.test(sessionId)) throw new Error(`not a session id: ${sessionId}`);
  if (!SESSION_ID.test(childId)) throw new Error(`not a session id: ${childId}`);
  return path.join(dir, `${sessionId}.sub`, `${childId}${JOURNAL_EXT}`);
}

// The ownership lock beside a session's state file.
export const lockPath = (dir: string, id: string): string => path.join(dir, `${id}.lock`);
