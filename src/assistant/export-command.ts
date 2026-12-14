// The `/export` command's semantics, one home for every caller of them: the chat's own
// flow (src/plugins/assistant.ts, `case 'export'`) and the daemon's `exportSession` — the
// web face's door, where the journal reads and the file's write stand because that is the
// machine the files are on. The document is the session's journal rendered as markdown
// (`exportMarkdown`, src/assistant/journal.ts, each subagent's journal folded where it
// began); a session with no journal renders its drawn rows through `rowOf` and says its
// beginning may be missing. The path is the shell's directory's (`~` the home, the host's
// own expansion), a file named after the session's own id when none is given. What is
// there already is never overwritten, and the file is written 0600 — the person's alone,
// as the session is. Every sentence the command says lives HERE: a note or a refusal is
// the host's own words out of either door.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exportMarkdown, rowOf, type JournalEvent } from './journal.js';
import { tildePath } from './shell.js';
import type { ViewRenderers } from './views.js';

// Nothing has been said in this session: there is nothing the document could hold.
export const exportNothing = '/export: nothing to export yet — nothing has been said in this session';
// The path rule's base is the shell's directory; a client that has not been told it says
// so instead of guessing where the person typed.
export const exportNoCwd = "/export: the shell's directory is not known yet — the brain has not answered";
// A file already there is refused and left exactly as it was.
export const exportExists = (dest: string): string => `/export: already exists, not overwritten — ${tildePath(dest)}`;
// A failure is reported in the failing thing's own words — the OS error's message.
export const exportFailed = (e: unknown): string => `/export: ${e instanceof Error ? e.message : String(e)}`;
// The document's own refusal for a write that did not take: the case whose own sentence
// this command keeps, and the failing thing's own words for every other.
export const exportRefusal = (e: unknown, dest: string): string =>
  (e as NodeJS.ErrnoException).code === 'EEXIST' ? exportExists(dest) : exportFailed(e);
// Where the document went. A session with no journal says what it exported from instead,
// so the difference is visible.
export const exportDone = (dest: string, fromRows: boolean): string =>
  fromRows
    ? `Exported this session to ${tildePath(dest)} — no journal yet, so from the rows this screen holds`
    : `Exported this session to ${tildePath(dest)}`;

// Where the document goes: the path the person gave (`~` is the home, and only at its
// head — `~user` is a name like any other), or a file named after the session's own id —
// under `here`, the shell's directory. `home` is the seam `tildePath` already keeps (the
// home the `~` spell stands for), resolved at each call — a caller passes one to speak of
// another world than the process's own.
export function exportDest(here: string, asked: string, id: string, home = os.homedir()): string {
  return path.resolve(here, asked.trim() ? asked.trim().replace(/^~(?=\/|$)/, home) : `session-${id || 'unsaved'}.md`);
}

// The person's own file, written 0600 and never over an existing one (`wx`). The error
// keeps the OS's own message — `exportRefusal` words it.
export function writeExport(dest: string, md: string): void {
  fs.writeFileSync(dest, md, { mode: 0o600, flag: 'wx' });
}

// The markdown of one session: its journal (`events`) as `exportMarkdown` folds it, with a
// `child` reader that answers a subagent's journal by id — or, for a session with no
// journal, its drawn rows (`rows`, a system row draws nothing) through `rowOf`, saying the
// beginning may be missing. `fromRows` is which of the two was rendered, what the note
// about the document's source reads.
export function exportDoc(o: {
  title: string;
  id: string;
  events: JournalEvent[] | null;
  rows: Record<string, unknown>[];
  child: (id: string) => JournalEvent[] | null;
  renderers: ViewRenderers;
}): { md: string; fromRows: boolean } {
  return o.events
    ? { md: exportMarkdown(o.events, { title: o.title, id: o.id, child: o.child }), fromRows: false }
    : {
      md: exportMarkdown(o.rows.map((m) => rowOf(m, o.renderers)).filter((e): e is JournalEvent => e !== null), { title: o.title, id: o.id || 'unsaved', noJournal: true }),
      fromRows: true,
    };
}
