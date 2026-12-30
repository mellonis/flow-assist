// What a session is called and when it last moved, as pure functions over its data:
// the title from the first thing the person said, and the time the list shows. A module
// of its own so a screen that draws a session never imports the session store.
import { askClock } from './child-ask-guard.js';
import { runMark, tildePath } from './shell.js';
import type { ViewRecord } from './views.js';

// A title is ONE line: the first non-empty line of what it is made from, every
// whitespace and control character (NEL among them) folded to one space as a label is,
// cut at TITLE_MAX code points with an ellipsis. Nothing asks the model for one.
export const TITLE_MAX = 70;
export function cutTitle(text: string): string {
  const line = (text.split('\n').find((l) => l.trim()) ?? '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
  const points = Array.from(line);
  return points.length > TITLE_MAX ? `${points.slice(0, TITLE_MAX - 1).join('')}…` : line;
}

// The first thing the person asked — what the list shows; a session that holds only
// `!commands` is named by the first of them.
export function sessionTitle(messages: Record<string, unknown>[]): string {
  // The host's own ask after a `!!command` is not something the person asked.
  const first = messages.find((m) => m.role === 'user' && m.hostAsk !== true && String(m.content ?? '').trim());
  const ran = first ? undefined : messages.find((m) => m.role === 'shell' && typeof m.command === 'string');
  const interactive = ran && Array.isArray(ran.views) ? ((ran.views[0] as ViewRecord | undefined)?.data as { interactive?: boolean } | undefined)?.interactive === true : false;
  return cutTitle(first ? String(first.content ?? '') : ran ? `${runMark(interactive)} ${String(ran.command)}` : '');
}

// "16:05" for today, "2026-09-20 16:05" for any other day. `now` is the clock seam
// (`askClock`), so a drawn stamp answers a test's pinned clock whatever the wall clock says.
export function sessionWhen(iso: string, now = new Date(askClock.now())): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '?';
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return d.toDateString() === now.toDateString() ? hm : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${hm}`;
}

// The chat's "where it is" line (one honest note row at the top of what is drawn): the
// project the session sits in, the shell's directory — named apart only when it is a
// different one, so a fresh run that agrees with itself says it once — and, for a
// session the person is back in, its title and when it last moved. Facts only, the
// paths as the person reads them (`~`); the caller redacts what is drawn.
export function whereNote(project: string | null, shell: string | null, title = '', when = ''): string {
  const p = project ? tildePath(project) : '';
  const s = shell ? tildePath(shell) : '';
  const moved = !!project && !!shell && project !== shell;
  const place = p || s ? `in ${p || s}` : '';
  const shellPart = moved ? `shell ${s}` : '';
  const sessionPart = title
    ? `"${title}"${when ? `, last ${when}` : ''}`
    : when ? `last ${when}` : '';
  return [place, shellPart, sessionPart].filter(Boolean).join(' · ');
}

// The notes whose text belongs in the chat's head strip rather than the transcript:
// the model in force, the project's instructions and the shell's directory. A note's
// prefix names the detail it is; the rest is the value, cut to one short line. Newest
// wins per label, and the rows themselves stay in the conversation and the journal.
// The `/clear` note is NOT one of them: it answers the person's own command, and the
// transcript keeps it.
export interface HeadDetail { label: string; value: string }
export interface HeadNotes<T> { visible: T[]; details: HeadDetail[] }
export const HEAD_DETAIL_VALUE_MAX = 120;
const HEAD_NOTE_PREFIXES: ReadonlyArray<{ prefix: string; label: string }> = [
  { prefix: 'model: ', label: 'model' },
  { prefix: 'Project instructions: ', label: 'Project instructions' },
  { prefix: 'now in ', label: 'shell' },
];
export function headNotesOf<T extends { role?: unknown; content?: unknown }>(rows: readonly T[]): HeadNotes<T> {
  const visible: T[] = [];
  const latest = new Map<string, string>();
  for (const row of rows) {
    if (row.role !== 'note') { visible.push(row); continue; }
    const text = String(row.content ?? '');
    const hit = HEAD_NOTE_PREFIXES.find((n) => text.startsWith(n.prefix));
    if (!hit) { visible.push(row); continue; }
    const raw = text.slice(hit.prefix.length).replace(/\s+/g, ' ').trim();
    const points = Array.from(raw);
    latest.set(hit.label, points.length > HEAD_DETAIL_VALUE_MAX ? `${points.slice(0, HEAD_DETAIL_VALUE_MAX - 1).join('')}…` : raw);
  }
  return { visible, details: [...latest].map(([label, value]) => ({ label, value })) };
}
