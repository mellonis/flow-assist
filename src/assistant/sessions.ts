// Chat sessions on disk, so a restart (an update, a crash) does not lose the
// conversation. One file per session, `<config dir>/sessions/<project>/<id>.json`; the
// app continues the latest one on start, `/clear` begins a new one and `/resume` goes
// back to an older one — as in Claude Code.
//
// A session belongs to the project it started in (`projectOf`): its files live under a
// mirror of that project's path (`projectHome`), a session with no project at the top
// level. Every `(dir, id)` function below takes a session's OWN directory — where its
// state file, journal and lock sit side by side; the ones that read every session
// (`listSessions`, `sessionRows`, `pruneSessions`, `sweepJournals`) take the root and walk
// the tree. A file written flat by an older host is read where it is, as a session with
// no project, and never moved ON ITS OWN: another process may hold its lock beside it,
// and a move would part the file from that lock. The one deliberate exception is the
// picker's own move (`moveSessionToProject`), which takes the lock itself before
// touching anything, precisely so it never parts a file from a lock someone else holds.
//
// A session is ONE object: what is on screen, what the model sees, the summary a
// `/compact` left, the plan and the last usage reading. They are three views of one
// conversation (`/compact` moves the history into the summary), so they are saved
// together or not at all — and the directory the conversation's shell commands were
// left in, the tools the model has loaded (the history calls them), and the model it
// runs. Not saved: an answer being written, a pending y/n or
// question, queued messages — restored, they would resolve into nothing.
//
// An image the person attached is saved as a ref — its path, hash, type and size
// (./images.ts) — never as its bytes: a session is written after every turn, and a
// screenshot in base64 would be most of every write. It is read again from the path
// when it is next sent.
//
// The files hold whatever the conversation held (tracker text, MR text), so they are
// the person's alone: directory 700, files 600. A write goes to a temp file and is
// renamed over the old one — a kill mid-write never leaves a file that breaks the
// next start; a file that does not parse is skipped, never fatal.
//
// Two more things guard against two processes on one session (see AGENTS.md,
// "Sessions survive a restart"): an ownership LOCK beside the file
// (`<id>.lock`) so a second process does not silently continue what a live one
// still holds, and a FINGERPRINT — the file's `rev` plus its `mtimeMs`/`size` on
// disk — so a save that finds the disk changed since it last read or wrote it
// never overwrites that. `rev` alone is not enough: a hand edit that leaves the
// number untouched, or an older host that never wrote one at all (so two
// different foreign writes both read as rev 0), would still read as unchanged —
// `mtimeMs`/`size` catch what the counter cannot. A mismatch on any of the three
// forks the conversation into a new session instead of overwriting what changed.
import { redactDeep } from './secrets.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { configDir } from '../config/load.js';
import { isImageRef, type ImageRef } from './images.js';
import { createRecallState, saveRecallState } from './recall.js';
import { readLegacyView, type ViewRecord } from './views.js';
import { moveStateFile, removeStateFile } from './state-file.js';
import { realOf, within } from './shell.js';
import { addCalls, callRun, readChange, readParts, type CallRun, type TurnPart } from './step.js';
import type { ChangeView } from './diff.js';
import type { ChatMessage, TokenUsage } from './agent.js';
import type { FrozenSkills } from './skill-model.js';
import type { Outcome } from './conversation-types.js';
import type { ResolvedScope } from './scope-resolve.js';
import type { PipelineSource } from '../server/protocol.js';
import { OUTCOME_AT, outcomeInput } from './outcome.js';
import type { PromiseItem } from './plan.js';
import { KEEP_VIEWS } from './view-memory.js';
import { cutTitle, sessionTitle } from './session-text.js';
import { JOURNAL_EXT, JOURNAL_GZ_EXT, SESSION_ID as ID, journalGzPath, journalPath, lockPath, subJournalPath } from './session-paths.js';
import type { RecordedVerdict } from './reviews.js';

export { KEEP_VIEWS } from './view-memory.js';
export { cutTitle, TITLE_MAX, sessionTitle, sessionWhen } from './session-text.js';
export { projectSessions } from './session-choice.js';
export { journalPath, journalGzPath, subJournalPath, lockPath } from './session-paths.js';

export const SESSION_VERSION = 1;
// Where a pipeline run came from: the pipeline's name, the agent file it works under, and
// the trigger that started it (a person, a schedule entry, a plugin's event or a plugin's
// own call). A session file keeps it as `source`; absent — an ordinary chat.
export interface RunSource { kind: 'pipeline'; name: string; agent: string; trigger: PipelineSource }

// What the state file keeps of a long conversation: the summary plus this many latest
// messages on each side (screen, model). Older turns are what `/compact` is for, and
// the journal beside the file (./journal.ts) keeps all of it. On the screen side only
// the conversation counts: a command's block (a `view` row) is kept under a smaller cap
// of its own, so a session that runs many commands keeps as much of what was said as
// one that runs none.
export const KEEP_MESSAGES = 400;
export const KEEP_SESSIONS = 50;

// A message waiting in a saved child's queue (`Queued` as the live queue keeps it): the
// words and WHO wrote them — the wake reads the line under that author's frame, and a
// sibling's stays that child's words. `hold` is deliberately not persisted: the wake drains
// one entry per turn whatever the hold was.
export type SavedQueued = { text: string; by: 'person' | 'model' | { sibling: string } };

// A child asleep under its session (`Session.children`), as the file keeps it: what it
// was started to do, who started it, the model history of its work — the same message
// shape the session's own `api` keeps (`ChatMessage`) — the messages waiting in its
// queue, and its own SLEEPING subtree one shape down (`children`). Only a sleeping child
// (its whole subtree asleep) is saved; one whose subtree runs is mid-work state and no
// file claims it (./conversation-session.ts, `savedChildren`).
export interface SavedChild {
  // Record-only: kept to correlate the row with the journal and frames the child wrote;
  // keys are per-process, and a rebuilt child takes a fresh live key.
  key: string;
  label: string;
  kind: 'task' | 'subagent';
  by: 'model' | 'person';
  task: string;
  model?: string;
  // The framed skill bodies the child's start preloaded, kept so a restored child's
  // system prompt carries them again.
  preloadText?: string;
  // The subagent's own journal file id (session-paths.ts): a rebuilt child's lines follow
  // its record where it lies. Absent for a task (its lines go to the journal above).
  subJournalId?: string;
  queue: SavedQueued[];
  messages: ChatMessage[];
  children?: SavedChild[];
}

export interface Session {
  version: number;
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: Record<string, unknown>[]; // the screen
  api: Record<string, unknown>[];      // the model's history
  summary: string;
  model?: string;                       // the model id this session runs; absent — ai.model
  effort?: string;                      // the thinking level it names (../thinking.ts); absent — the model's own
  // `id` is `t3`, or a number in an older file, which `Plan.load` reads as `t3`. A
  // `done` item carries `evidence` — the refs its claim stands on — and an item names its
  // `source`, the design line it implements (`<no source>` is stored absent); `load` keeps both.
  plan: { id: number | string; text: string; status: string; evidence?: string[]; source?: string }[];
  // How the session's work ended, declared by `set_outcome`; absent — it has not said.
  // Additive: `version` stays 1, and a reader that knows no outcome ignores the key.
  outcome?: Outcome;
  // The unassigned promises beside the plan: a design source no item carries, open
  // until a decision closes it, and the closed records with their reasons. Additive
  // like `outcome`: absent in older sessions, `version` stays 1.
  promises?: PromiseItem[];
  // The reviewer verdicts delivered to this session's record (`./reviews.ts`): each
  // parsed from a child's report where it landed, with the child's label and the
  // delivery's stamp. Additive like `promises`: absent in older sessions, `version`
  // stays 1.
  verdicts?: RecordedVerdict[];
  // The children asleep under this session, in the order they started, saved only when
  // every one of them sleeps (./conversation-session.ts, `savedChildren`) and rebuilt at
  // the next open. Additive like `outcome`: absent in older sessions, `version` stays 1.
  children?: SavedChild[];
  usage: TokenUsage | null;
  prompts: string[];                   // ↑/↓ history of the field
  draft: string;                       // what was typed and not sent
  subject?: string | null;             // written by older hosts (what the screen was about); read, no longer written or used
  shellCwd?: string | null;            // where `!command` / run_command were last left (null — the default)
  recentCwd?: string[];                // the directories the shell has been in this session, newest first (what `/cd` completes against); absent in older sessions
  tools?: string[];                    // the tools the model loaded (tools on demand); absent in older sessions
  images?: ImageRef[];                 // what each `[Image #N]` of the conversation stands for; absent in older sessions
  imageSeq?: number;                   // the last N given out — numbering goes on from it
  recall?: { stubbed: string[]; turns: number }; // the bulky items sent as stubs (by id) and the turns since the last batch (./recall.ts)
  autoMode?: 'reads' | 'all';          // the auto mode the session was left in (./auto.ts); absent — `ask`
  // The skills list frozen at the session's first request: the block the prompt carries
  // and the set the last change note described (./skill-model.ts, `FrozenSkills`).
  // Additive like the fields above: absent in older sessions, `version` stays 1.
  skillsList?: FrozenSkills;
  closed?: boolean;                    // left with /clear — its row stays listed
  project?: string | null;             // the project it started in (`projectOf`), decided once; absent — none
  // Where a pipeline run came from; absent — an ordinary chat. Additive like `outcome`:
  // `version` stays 1, and a reader that knows no source ignores the key.
  source?: RunSource;
  answeredAt?: string;                 // when an answer or a background result last came; absent — none yet
  seenAt?: string;                     // when a chat last showed its end (`unseenAnswer`)
  // When the session was archived (`archiveSession`): its row leaves the list and its
  // journals are compressed beside it; absent — not archived. Additive like `outcome`:
  // `version` stays 1, and a reader that knows no archive ignores the key.
  archivedAt?: string;
  // The lens the session was started under (`/new @@<scope>`): the resolved scope as it
  // stood at the start, kept so the same session opens the same way; absent — the chat's
  // own shape. Additive like `outcome`: `version` stays 1.
  scope?: ResolvedScope;
  rev?: number;                        // bumped by every saveSession; absent (an older host) reads as 0
}

// `dir` — the directory the file was found in (the session's own, for every
// `(dir, id)` function); `project` — the one it recorded, null for none; `archived` —
// whether its state file carries `archivedAt` (`archiveSession`).
export interface SessionInfo { id: string; title: string; updatedAt: string; turns: number; closed: boolean; archived: boolean; dir: string; project: string | null }

// null — sessions stay in memory. That is the case under `bun test` (NODE_ENV=test)
// with no dir named: a test that boots the app must never write into, or continue,
// the person's own saved chats.
export function sessionsDir(config: Record<string, unknown> | undefined, env: Record<string, string | undefined> = process.env): string | null {
  const raw = (config?.sessions as { dir?: unknown } | undefined)?.dir;
  if (!raw) return env.NODE_ENV === 'test' ? null : path.join(configDir(), 'sessions');
  const expanded = String(raw).replace(/^~(?=\/|$)/, os.homedir());
  return path.isAbsolute(expanded) ? expanded : path.resolve(process.cwd(), expanded);
}

// ─── Where a session lives ──────────────────────────────────────────────────────
// The project a directory belongs to: the nearest directory at or above it with a
// `.git` (a directory, or a file in a worktree) — so a `shell.roots` entry that is a
// whole workspace of repositories keeps each repository a project of its own — as long
// as that repository lies inside the innermost root holding the directory; the root
// itself when no repository lies between it and the directory; outside every root the
// nearest repository; else none. By real path, as the roots are compared everywhere
// (./shell.ts, `dirAllowed`).
export function gitRootOf(dir: string): string | null {
  for (let d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    if (path.dirname(d) === d) return null;
  }
}
export function projectOf(dir: string, roots: string[], gitRoot: (dir: string) => string | null = gitRootOf): string | null {
  const real = realOf(path.resolve(dir));
  const root = roots.map(realOf).filter((r) => within(real, r)).sort((a, b) => b.length - a.length)[0];
  const repo = gitRoot(real);
  if (!root) return repo;
  return repo && within(repo, root) ? repo : root;
}

// A project's sessions directory: the project's path mirrored under the root, its
// separators kept as directories (`/Users/me/app` → `<root>/Users/me/app`); no project
// is the root itself.
export function projectHome(root: string, project: string | null): string {
  if (!project) return root;
  return path.join(root, ...project.split(/[\\/]/).filter((seg) => seg && seg !== '.' && seg !== '..').map((seg) => seg.replace(/:$/, '')));
}
const projectRead = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
// A saved trigger, held to the closed source union: a kind no reader knows, or a kind
// whose own field is missing, reads as no trigger at all (and so no source).
const pipelineSourceRead = (v: unknown): PipelineSource | null => {
  if (!v || typeof v !== 'object') return null;
  const s = v as Record<string, unknown>;
  switch (s.kind) {
    case 'person': return { kind: 'person' };
    case 'schedule': return typeof s.id === 'string' && s.id ? { kind: 'schedule', id: s.id } : null;
    case 'event': return typeof s.plugin === 'string' && s.plugin && typeof s.key === 'string' && s.key ? { kind: 'event', plugin: s.plugin, key: s.key } : null;
    case 'plugin': return typeof s.plugin === 'string' && s.plugin ? { kind: 'plugin', plugin: s.plugin } : null;
    default: return null;
  }
};
// A saved run source, held to its own shape: a value a reader could not name reads as no
// source — a session is never dropped for it.
export const runSourceRead = (v: unknown): RunSource | undefined => {
  if (!v || typeof v !== 'object') return undefined;
  const r = v as Record<string, unknown>;
  const trigger = pipelineSourceRead(r.trigger);
  if (r.kind !== 'pipeline' || typeof r.name !== 'string' || typeof r.agent !== 'string' || !trigger) return undefined;
  return { kind: 'pipeline', name: r.name, agent: r.agent, trigger };
};

// Every directory of the tree, the root first. A link is never followed: the tree is
// ours, and a link in it leads somewhere that is not. A session's `<id>.sub` directory
// is not part of the tree: it belongs to the session and goes with it, so what lies in
// it is never taken for a session's file.
const MAX_DEPTH = 64;
const SUB_DIR = /^([0-9T-]{19}-[0-9a-f]{4})\.sub$/;
const FIRST_LINE_MAX = 64 * 1024;

// The extension a journal's name carries: `.log.jsonl`, or `.log.jsonl.gz` for a
// journal its session's archive compressed; null for any other name.
function journalExtOf(name: string): string | null {
  if (name.endsWith(JOURNAL_GZ_EXT)) return JOURNAL_GZ_EXT;
  return name.endsWith(JOURNAL_EXT) ? JOURNAL_EXT : null;
}

// The first line of a file, read without the rest of it; null when it is unreadable or
// longer than `FIRST_LINE_MAX`.
function firstLineOf(file: string): string | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(FIRST_LINE_MAX);
    const n = fs.readSync(fd, buf, 0, FIRST_LINE_MAX, 0);
    const text = buf.toString('utf8', 0, n);
    const nl = text.indexOf('\n');
    if (nl >= 0) return text.slice(0, nl);
    return n < FIRST_LINE_MAX ? text : null;
  } catch { return null; } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* closed */ } }
  }
}

// How much one compressed journal's bounded inflate may yield: room past the line bound
// for the lines after the first, so a journal whose first line fits still reads while a
// stream that inflates past all reason stops at this many bytes.
const GZ_READ_MAX = FIRST_LINE_MAX * 4;

// The first line of a compressed journal (`*.log.jsonl.gz`), read without the rest of
// it: a bounded prefix of the file is inflated under an output bound, and the line it
// opens with is bounded as `firstLineOf` bounds a plain journal's. A prefix yields the
// start of the journal, so the first line is the first thing it carries; a prefix whose
// output would exceed the bound is tried shorter, and one that yields no line end is
// given up on. null when the file is unreadable, is no gzip at all, or its first line
// runs past the bound.
function firstLineOfGz(file: string): string | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(FIRST_LINE_MAX);
    const n = fs.readSync(fd, buf, 0, FIRST_LINE_MAX, 0);
    if (n === 0) return '';
    for (let take = n; take > 0; take = Math.floor(take / 2)) {
      let text: string;
      try {
        text = zlib.gunzipSync(buf.subarray(0, take), { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: GZ_READ_MAX }).toString('utf8');
      } catch { continue; } // over the output bound, or no gzip — a shorter prefix, else give up
      const nl = text.indexOf('\n');
      if (nl >= 0) return text.slice(0, nl);
      // No line end in it: only the whole file read gives the journal's single line.
      if (take === n && n < FIRST_LINE_MAX) return text.length < FIRST_LINE_MAX ? text : null;
      return null;
    }
    return null;
  } catch { return null; } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* closed */ } }
  }
}

// Whether a directory entry is a session's `.sub`. The name is `<session-id>.sub` and
// the entry is a directory (or a link, which is only ever unlinked). With that session's
// state file or journal beside it — plain or compressed, which is what an archived
// session keeps — it is that session's, whatever it holds, and nothing in it is read.
// With neither beside it, it is a `.sub` only when every entry in it is a plain file
// ending in `.log.jsonl` or `.log.jsonl.gz` whose first line names that session as its
// `root` (an empty one qualifies). A name alone is not enough: a project directory can
// be called anything, and the sessions inside one are the person's, to be listed and
// kept. A directory of that name that fails the test is an ordinary project directory.
function isSubDir(dir: string, e: fs.Dirent): boolean {
  const m = SUB_DIR.exec(e.name);
  if (!m) return false;
  if (e.isSymbolicLink()) return true;
  if (!e.isDirectory()) return false;
  if (fs.existsSync(fileOf(dir, m[1]!)) || fs.existsSync(journalPath(dir, m[1]!)) || fs.existsSync(journalGzPath(dir, m[1]!))) return true;
  const sub = path.join(dir, e.name);
  let inside: fs.Dirent[];
  try { inside = fs.readdirSync(sub, { withFileTypes: true }); } catch { return false; }
  for (const i of inside) {
    const ext = i.isFile() ? journalExtOf(i.name) : null;
    if (!ext) return false;
    const line = ext === JOURNAL_GZ_EXT ? firstLineOfGz(path.join(sub, i.name)) : firstLineOf(path.join(sub, i.name));
    if (line === null) return false;
    try { if ((JSON.parse(line) as { root?: unknown } | null)?.root !== m[1]) return false; } catch { return false; }
  }
  return true;
}
function sessionDirs(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    out.push(dir);
    if (depth >= MAX_DEPTH) return;
    for (const e of entries) if (e.isDirectory() && !isSubDir(dir, e)) walk(path.join(dir, e.name), depth + 1);
  };
  walk(root, 0);
  return out;
}
const namesIn = (dir: string): string[] => {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name); } catch { return []; }
};
const newestFirst = (a: { updatedAt: string }, b: { updatedAt: string }) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0);

// Sortable and unique enough for one person: 2026-09-21T16-05-09-4f2a.
export function newSessionId(now = new Date()): string {
  return `${now.toISOString().slice(0, 19).replace(/:/g, '-')}-${Math.random().toString(16).slice(2, 6)}`;
}

const fileOf = (dir: string, id: string) => {
  if (!ID.test(id)) throw new Error(`not a session id: ${id}`);
  return path.join(dir, `${id}.json`);
};
export const JOURNAL_DAYS = 0;

// The screen list as the state file keeps it: the latest `keep` conversation rows —
// every row but a `view` — and, among them, the latest `keepViews` view rows in their
// places.
export function trimScreen(messages: Record<string, unknown>[], keep = KEEP_MESSAGES, keepViews = KEEP_VIEWS): Record<string, unknown>[] {
  let start = 0;
  for (let i = messages.length - 1, n = 0; i >= 0; i--) {
    if (messages[i]!.role === 'view') continue;
    if (++n > keep) { start = i + 1; break; }
  }
  const tail = messages.slice(start);
  let views = tail.filter((m) => m.role === 'view').length;
  return views <= keepViews ? tail : tail.filter((m) => m.role !== 'view' || views-- <= keepViews);
}

// The model's history as the state file keeps it: about the latest `keep` messages,
// cut where a turn begins — something the person said or ran, or a background result —
// never between a call and its result, which a provider refuses to be sent. The cut
// moves forward to the next turn; when the last turn alone is longer than `keep`, it is
// kept whole, from where it began.
export function trimHistory(api: Record<string, unknown>[], keep = KEEP_MESSAGES): Record<string, unknown>[] {
  if (api.length <= keep) return api;
  const begins = (m: Record<string, unknown>) => m.role === 'user' || m.role === 'bg' || m.role === 'shell';
  const cut = api.length - keep;
  const next = api.findIndex((m, i) => i >= cut && begins(m));
  if (next >= 0) return api.slice(next);
  const last = api.findLastIndex(begins);
  return api.slice(Math.max(0, last));
}

// Something the person said, or a `!command` they ran.
export const bySomeone = (m: Record<string, unknown>) => m.role === 'user' || m.role === 'shell';

// A session worth keeping has something the person said or ran in it.
export const isEmpty = (s: Pick<Session, 'messages'>) => !s.messages.some(bySomeone);

// The rev already on disk for a session file — 0 for one that does not exist, does
// not parse, or was written by a host old enough to have no `rev` field at all.
function readRev(file: string): number {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { rev?: unknown };
    return Number.isInteger(raw?.rev) ? (raw.rev as number) : 0;
  } catch { return 0; }
}

// The rev currently on disk for a session, by id — a plain peek at the counter
// alone. `sessionFingerprint` below is what a save actually checks against; this
// stays exported for callers (and tests) that want the counter on its own.
export function sessionRev(dir: string, id: string): number {
  try { return readRev(fileOf(dir, id)); } catch { return 0; }
}

// What a save compares the disk against before writing: the `rev` a save bumps,
// plus the file's own `mtimeMs`/`size` — the two `rev` cannot see through (a hand
// edit that leaves the number alone, or two different foreign writes that both
// have no `rev` field and so both read as 0). A file that does not exist reads as
// the same all-zero fingerprint a session with nothing written yet starts from, so
// "nothing there" and "nothing seen yet" compare equal.
export interface SessionFingerprint { rev: number; mtimeMs: number; size: number }
const NO_FILE_FINGERPRINT: SessionFingerprint = { rev: 0, mtimeMs: 0, size: 0 };

function fingerprintOf(file: string): SessionFingerprint {
  try {
    const stat = fs.statSync(file);
    return { rev: readRev(file), mtimeMs: stat.mtimeMs, size: stat.size };
  } catch { return NO_FILE_FINGERPRINT; }
}

// The fingerprint currently on disk for a session, by id — read at every load and
// every successful write, and compared before every later write so a save never
// overwrites a change it has not seen.
export function sessionFingerprint(dir: string, id: string): SessionFingerprint {
  try { return fingerprintOf(fileOf(dir, id)); } catch { return NO_FILE_FINGERPRINT; }
}

export const sessionFingerprintsEqual = (a: SessionFingerprint, b: SessionFingerprint): boolean =>
  a.rev === b.rev && a.mtimeMs === b.mtimeMs && a.size === b.size;

// A saved child's history is bounded as the session's own is, at every level of the tree
// (`trimHistory`); its queue, label and journal id ride whole.
function boundChild(ch: SavedChild): SavedChild {
  return {
    ...ch,
    messages: trimHistory(ch.messages as unknown as Record<string, unknown>[]) as unknown as SavedChild['messages'],
    ...(ch.children?.length ? { children: ch.children.map(boundChild) } : {}),
  };
}

// Returns the fingerprint this save was written with — rev is always the disk's
// previous rev + 1 regardless of what `s.rev` held coming in (rev is this
// function's own counter, not the caller's to set), and mtimeMs/size are read back
// off the renamed file so the caller's record matches the disk exactly.
export function saveSession(dir: string, s: Session): SessionFingerprint {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = fileOf(dir, s.id);
  const rev = readRev(file) + 1;
  const body: Session = {
    ...s,
    version: SESSION_VERSION,
    title: s.title || sessionTitle(s.messages),
    rev,
    // `live` is the half-written text of a round in progress — not a message yet.
    messages: trimScreen(s.messages).map(({ live: _live, liveQuiet: _quiet, ...m }) => m),
    api: trimHistory(s.api),
    // A child's history at every level of its tree; its queue and label ride whole.
    ...(s.children?.length ? { children: s.children.map(boundChild) } : {}),
  };
  const tmp = `${file}.${process.pid}.tmp`;
  // Nothing is written with a known secret in it (./secrets.ts) — the backstop behind
  // the choke points: the model's own history holds its tool calls' arguments and its
  // rounds' text as they came.
  fs.writeFileSync(tmp, JSON.stringify(redactDeep(body)), { mode: 0o600 });
  fs.renameSync(tmp, file);
  const stat = fs.statSync(file);
  return { rev, mtimeMs: stat.mtimeMs, size: stat.size };
}

// The state file rewritten where it lies, through a temp file renamed over it,
// `redactDeep` and 0600 as every write here. The in-place patches go through it — a
// move's `project`, an archive's `archivedAt` — keeping every other field verbatim: a
// plain parse-patch-write, never `saveSession`, which would re-trim the screen and bump
// `rev`, and a patch is not a content edit.
function writeSessionFile(file: string, body: Record<string, unknown>): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(redactDeep(body)), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// The state file's JSON as it lies on disk, parsed and not normalized — what the
// in-place patches read before they write; null when the file is missing, does not
// parse, or holds anything but an object.
function readSessionFile(file: string): Record<string, unknown> | null {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  } catch { return null; }
}

// A saved subject; an old session may hold a number there.
const subjectOf = (v: unknown): string | null => (typeof v === 'string' || typeof v === 'number' ? String(v) : null);

// A saved outcome, held to the closed status union and the declaration's own shape
// (src/assistant/outcome.ts): a value a reader could not name (a hand edit, a file from a
// future host) reads as no outcome at all — a session is never dropped for it. A break a
// hand wrote becomes a space, exactly as the writer cleaned it; a value over the cap or a
// stamp that is not the conversation's ISO instant reads as no declaration. The stamp is
// the conversation's, and only one in its shape counts.
const outcomeRead = (v: unknown): Outcome | undefined => {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.at !== 'string' || !OUTCOME_AT.test(o.at)) return undefined;
  const made = outcomeInput({ status: o.status, artifact: o.artifact, summary: o.summary });
  if (typeof made === 'string') return undefined;
  return {
    status: made.status,
    at: o.at,
    ...(made.artifact ? { artifact: made.artifact } : {}),
    ...(made.summary ? { summary: made.summary } : {}),
    // The run's stamps ride the declaration like the status does; a value that is not a
    // boolean is not a stamp.
    ...(o.caughtUp === true ? { caughtUp: true } : {}),
    ...(o.recovered === true ? { recovered: true } : {}),
  };
};

// Views as a session keeps them: records — the renderer's kind and the tool's data —
// never drawn rows. Two readings on the way in: a view saved while its tool still ran
// (the process ended mid-command) is `failed`, or its clock would tick forever after
// a restart; and a console view saved before renderers is read as a record. Anything
// else — a stray string or number in the array, an object with no `kind` string — is
// not a view a renderer can draw (`frameView`/`resolveRenderer` need `kind` to be a
// string) and is dropped rather than reaching the screen and throwing.
export function normalizeViews(messages: Record<string, unknown>[]): Record<string, unknown>[] {
  return messages.map((m) => {
    if (!Array.isArray(m.views)) return m;
    const views = (m.views as unknown[]).map((v) => {
      const old = readLegacyView(v);
      if (old) return old;
      const r = v as ViewRecord | null;
      if (!r || typeof r !== 'object' || typeof r.kind !== 'string') return null;
      return r.phase === 'live' ? { ...r, phase: 'failed' } : r;
    }).filter((v): v is ViewRecord => v !== null);
    return { ...m, views };
  });
}

// A turn's parts as a session keeps them (src/assistant/step.ts): the steps and the
// changes, in the order they happened. An older session (saved before turns were
// drawn in time order) keeps them by category instead — the text of its tool rounds (`process`;
// `shown`, the part of it that had been on screen) and every change of the turn
// (`changes`) and the turn's whole trail of calls (`toolRuns`) — and reads as those
// parts in that old order: the text, then the changes, then the calls (the trail was
// drawn under the answer; as the last part it stands just before it). `step` (the
// one-line summary that went with it) is dropped. A part that is not one a renderer
// can draw is dropped too, and a "message" that is not an object at all is not a
// message.
export function normalizeParts(messages: unknown[]): Record<string, unknown>[] {
  return messages.filter((m): m is Record<string, unknown> => !!m && typeof m === 'object' && !Array.isArray(m)).map((m) => {
    if (m.role !== 'assistant') return m;
    const { process, shown, changes, toolRuns, step: _step, liveAs: _liveAs, live: _live, liveQuiet: _quiet, parts, ...rest } = m;
    // A call that left a view is drawn by its view message already.
    const calls = Array.isArray(toolRuns)
      ? toolRuns.filter((r) => !(Array.isArray((r as { views?: unknown } | null)?.views) && ((r as { views: unknown[] }).views.length > 0))).map(callRun).filter((c): c is CallRun => c !== null)
      : [];
    // An old-format trail belongs to the turn, drawn under the answer — never a step's
    // own calls, so an empty step stands between it and the text before (as `endRound` does).
    const trail = (ps: TurnPart[]): TurnPart[] => (calls.length && ps.at(-1)?.kind === 'text' ? addCalls([...ps, { kind: 'text', text: '' }], calls) : addCalls(ps, calls));
    if (Array.isArray(parts)) {
      const kept = trail(readParts(parts));
      return kept.length ? { ...rest, parts: kept } : rest;
    }
    const text = [process, shown].find((t): t is string => typeof t === 'string' && !!t.trim());
    const old: TurnPart[] = trail([
      ...(text ? [{ kind: 'text' as const, text }] : []),
      ...(Array.isArray(changes) ? changes.map(readChange).filter((c): c is ChangeView => c !== null).map((change) => ({ kind: 'change' as const, change })) : []),
    ]);
    return old.length ? { ...rest, parts: old } : rest;
  });
}

// A queued entry as the file keeps it (`SavedQueued`): `{ text, by }` as the live queue
// keeps it, or the bare string an older file wrote (what its reader made of it: the
// person's words). `by === 'model'` reads `model`, a `{ sibling }` keeps its sender under
// that child's own frame, EVERYTHING else reads `person` — mirroring the live drain's own
// frame choice and the narrow ownership note below. The sibling shape is what keeps a
// sibling's words off the person's frame on the wake; an unknown word still person-frames
// (a hand-edited file is the standing "stops the accident, not the forger" caveat).
const queuedRead = (v: unknown): SavedQueued | null => {
  if (typeof v === 'string') return { text: v, by: 'person' };
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.text !== 'string') return null;
  if (o.by === 'model') return { text: o.text, by: 'model' };
  const sib = o.by && typeof o.by === 'object' && !Array.isArray(o.by) ? (o.by as { sibling?: unknown }).sibling : undefined;
  return { text: o.text, by: typeof sib === 'string' ? { sibling: sib } : 'person' };
};

// A saved child as the file keeps it (`SavedChild`), one level of the tree at a time: a
// reader checks every field on the way in so a hand edit or a future host's file never
// reaches a conversation as a child it cannot start. An entry that is not an object with
// a label and a task is dropped rather than breaking the session; a `by` that is not
// `model` reads `person`, the narrower ownership; a `subJournalId` that is not an id
// reads absent (the child starts a file of its own); a label keeps its every character (a
// newline in it is one field of the file, never a second row).
export const childRead = (v: unknown): SavedChild | null => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.label !== 'string' || typeof o.task !== 'string') return null;
  const kind = o.kind === 'task' ? 'task' : o.kind === 'subagent' ? 'subagent' : null;
  if (!kind) return null;
  const kids = childrenRead(o.children);
  return {
    key: typeof o.key === 'string' ? o.key : '',
    label: o.label,
    kind,
    by: o.by === 'model' ? 'model' : 'person',
    task: o.task,
    ...(typeof o.model === 'string' && o.model ? { model: o.model } : {}),
    ...(typeof o.preloadText === 'string' && o.preloadText ? { preloadText: o.preloadText } : {}),
    ...(typeof o.subJournalId === 'string' && ID.test(o.subJournalId) ? { subJournalId: o.subJournalId } : {}),
    queue: (Array.isArray(o.queue) ? o.queue : []).map(queuedRead).filter((q): q is SavedQueued => q !== null),
    messages: (Array.isArray(o.messages) ? o.messages : []).filter(
      (m): m is ChatMessage => !!m && typeof m === 'object' && !Array.isArray(m),
    ),
    ...(kids?.length ? { children: kids } : {}),
  };
};
const childrenRead = (v: unknown): SavedChild[] | undefined => {
  const rows = (Array.isArray(v) ? v : []).map(childRead).filter((c): c is SavedChild => c !== null);
  return rows.length ? rows : undefined;
};
// The frozen skills list as a file keeps it: a string block and a map of string hashes.
// Anything else — a hand-edited file — reads as no baseline, which the next request takes fresh.
const skillsListRead = (v: unknown): FrozenSkills | undefined => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const o = v as { block?: unknown; noted?: unknown };
  if (typeof o.block !== 'string' || !o.noted || typeof o.noted !== 'object' || Array.isArray(o.noted)) return undefined;
  const noted: Record<string, string> = {};
  for (const [id, hash] of Object.entries(o.noted as Record<string, unknown>)) {
    if (typeof hash !== 'string') return undefined;
    noted[id] = hash;
  }
  return { block: o.block, noted };
};

export function loadSession(dir: string, id: string): Session | null {
  try {
    const s = JSON.parse(fs.readFileSync(fileOf(dir, id), 'utf8')) as Session;
    if (!s || s.version !== SESSION_VERSION || !Array.isArray(s.messages) || !Array.isArray(s.api)) return null;
    return {
      ...s,
      messages: normalizeViews(normalizeParts(s.messages)),
      summary: typeof s.summary === 'string' ? s.summary : '',
      plan: Array.isArray(s.plan) ? s.plan : [],
      promises: Array.isArray(s.promises) ? s.promises : undefined,
      verdicts: Array.isArray(s.verdicts) ? s.verdicts : undefined,
      children: childrenRead((s as { children?: unknown }).children),
      outcome: outcomeRead(s.outcome),
      usage: s.usage ?? null,
      prompts: Array.isArray(s.prompts) ? s.prompts.map(String) : [],
      draft: typeof s.draft === 'string' ? s.draft : '',
      // A session may hold this as `issue`, an earlier spelling; read either, write the new one.
      subject: subjectOf(s.subject ?? (s as { issue?: unknown }).issue),
      // Checked again when it is used: a directory that has gone or left the roots
      // since reads as the default (`createShellState`).
      shellCwd: typeof s.shellCwd === 'string' ? s.shellCwd : null,
      recentCwd: Array.isArray(s.recentCwd) ? s.recentCwd.filter((n): n is string => typeof n === 'string') : [],
      // A tool not currently offered (its plugin missing or removed) stays in the
      // list and is simply never sent — the request is built from what exists.
      tools: Array.isArray(s.tools) ? s.tools.filter((n): n is string => typeof n === 'string') : [],
      images: Array.isArray(s.images) ? s.images.filter(isImageRef) : [],
      imageSeq: Number.isInteger(s.imageSeq) && (s.imageSeq as number) > 0 ? s.imageSeq : 0,
      // The ids are content hashes, so a set saved by any host still names the same
      // items; anything that is not a list of strings reads as nothing stubbed.
      recall: saveRecallState(createRecallState(s.recall)),
      rev: Number.isInteger(s.rev) ? (s.rev as number) : 0,
      // Anything but the two modes that change what asks reads as `ask`, which is the
      // field's absence.
      autoMode: s.autoMode === 'reads' || s.autoMode === 'all' ? s.autoMode : undefined,
      skillsList: skillsListRead(s.skillsList),
      model: typeof s.model === 'string' && s.model.trim() ? s.model.trim() : undefined,
      // The thinking level a saved session named; anything else — an older file's
      // absence included — reads as undefined, the model's own.
      effort: typeof s.effort === 'string' && s.effort.trim() ? s.effort.trim() : undefined,
      project: projectRead(s.project),
      source: runSourceRead(s.source),
      answeredAt: typeof s.answeredAt === 'string' ? s.answeredAt : '',
      seenAt: typeof s.seenAt === 'string' ? s.seenAt : '',
      archivedAt: typeof s.archivedAt === 'string' && s.archivedAt ? s.archivedAt : undefined,
    };
  } catch {
    return null;
  }
}

// Every session under the root, newest first; a file that does not parse is left out.
export function listSessions(root: string): SessionInfo[] {
  const out: SessionInfo[] = [];
  for (const dir of sessionDirs(root)) {
    for (const n of namesIn(dir)) {
      const id = n.replace(/\.json$/, '');
      if (!n.endsWith('.json') || !ID.test(id)) continue;
      const s = loadSession(dir, id);
      if (s) out.push({ id, title: s.title || sessionTitle(s.messages), updatedAt: s.updatedAt, turns: s.messages.filter(bySomeone).length, closed: s.closed === true, archived: !!s.archivedAt, dir, project: s.project ?? null });
    }
  }
  return out.sort(newestFirst);
}

// Removes `dir` and each parent above it that is left empty, up to — never including —
// `root`: a mirror directory a prune or a delete emptied. A directory with anything in
// it stays, and so does one outside `root`.
export function dropEmptyDirs(dir: string, root: string): void {
  for (let d = path.resolve(dir); d !== path.resolve(root) && within(d, path.resolve(root)); d = path.dirname(d)) {
    try { fs.rmdirSync(d); } catch { return; } // not empty, or gone
  }
}

// ─── The picker's rows ──────────────────────────────────────────────────────────
// What the session picker lists (src/assistant/session-picker.ts). Besides the title
// the filter reads `text`: the person's words, the answers and the commands run,
// lower-cased — at most SEARCH_TEXT_MAX characters per session, the NEWEST kept, since
// the word a person looks for is most often one said lately.
export const SEARCH_TEXT_MAX = 64 * 1024;
// One session as the list carries it. `unseen` is the brain's attention mark — a put-away
// answer nobody here has read (the registry's `unseen` bookkeeping) — carried so a screen
// counts what the brain owes the person; absent is "not owed". `archived` is the moment
// the session was archived (`archiveSession`); absent — it is in the list.
export interface SessionRow { id: string; title: string; updatedAt: string; turns: number; bytes: number; lock: LockState; status: SessionStatus; closed?: boolean; archived?: string; outcome?: Outcome; source?: RunSource; unseen?: boolean; text: string; dir: string; project: string | null }

// What a session is doing, for the picker to say — the brain's own reading of its live
// conversations and of what is on disk: `working` and `waiting` are a live conversation
// while a turn or a `!command` runs, or while a y/n or a question waits, and a session
// the brain holds for its background tasks while they run; `held` — another live process
// has its lock; `done` — its last message is an answer or a background result no chat has
// shown since it came (`unseenAnswer`); `idle` otherwise.
export type SessionStatus = 'working' | 'waiting' | 'held' | 'done' | 'idle';

// Whether a session ends in an answer nobody has seen: the last thing said in it — by
// the person, the model, a command or a background result; notes and views are not
// said — is the model's answer or a background result, and it came after the last time
// a chat showed the end. The times are ISO strings, compared as such; an answer seen at
// the moment it came is seen.
export function unseenAnswer(messages: unknown[], answeredAt: string, seenAt: string): boolean {
  if (!answeredAt || (seenAt && seenAt >= answeredAt)) return false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as Record<string, unknown> | null;
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'assistant' || m.role === 'bg') return true;
    if (m.role === 'user' || m.role === 'shell') return false;
  }
  return false;
}

export function searchText(messages: unknown[]): string {
  let out = '';
  for (let i = messages.length - 1; i >= 0 && out.length < SEARCH_TEXT_MAX; i--) {
    const m = messages[i] as Record<string, unknown> | null;
    if (!m || typeof m !== 'object') continue;
    const t = m.role === 'user' && m.hostAsk !== true ? String(m.content ?? '')
      : m.role === 'assistant' && typeof m.content === 'string' ? m.content
      : m.role === 'shell' && typeof m.command === 'string' ? m.command
      : '';
    if (t) out = out ? `${t}\n${out}` : t;
  }
  return out.toLowerCase().slice(-SEARCH_TEXT_MAX); // lower-cased first: a few characters grow
}

// Every session under the root, newest first. One file is parsed at a time and dropped
// once its row is made, so the list never holds every conversation at once — only each
// one's bounded `text`. The brain reads it for the picker's list when that list is asked
// for, and the files are scanned again on every ask. A file that does not parse is left
// out, as `listSessions` leaves it.
export function sessionRows(root: string, token: string, deps: LockDeps = {}): SessionRow[] {
  const out: SessionRow[] = [];
  for (const dir of sessionDirs(root)) for (const n of namesIn(dir)) {
    const id = n.replace(/\.json$/, '');
    if (!n.endsWith('.json') || !ID.test(id)) continue;
    try {
      const file = path.join(dir, n);
      const bytes = fs.statSync(file).size;
      const s = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Session> | null;
      if (!s || s.version !== SESSION_VERSION || !Array.isArray(s.messages) || !Array.isArray(s.api)) continue;
      const messages = (s.messages as unknown[]).filter((m): m is Record<string, unknown> => !!m && typeof m === 'object');
      const lock = lockState(dir, id, token, deps);
      const outcome = outcomeRead(s.outcome);
      const source = runSourceRead(s.source);
      out.push({
        id, title: (typeof s.title === 'string' && s.title) || sessionTitle(messages), updatedAt: String(s.updatedAt ?? ''),
        turns: messages.filter(bySomeone).length, bytes, lock, text: searchText(messages),
        ...(s.closed === true ? { closed: true } : {}),
        ...(typeof s.archivedAt === 'string' && s.archivedAt ? { archived: s.archivedAt } : {}),
        ...(outcome ? { outcome } : {}),
        ...(source ? { source } : {}),
        status: lock === 'held' ? 'held' : unseenAnswer(messages, typeof s.answeredAt === 'string' ? s.answeredAt : '', typeof s.seenAt === 'string' ? s.seenAt : '') ? 'done' : 'idle',
        dir, project: projectRead(s.project),
      });
    } catch { /* unreadable — left out */ }
  }
  return out.sort(newestFirst);
}

// `/clear`: the conversation stays on the list, its row closed.
// Its state file is a mirror of a live session, so it goes: a watcher must not read a
// wait that nobody is going to answer.
export function closeSession(dir: string, id: string): void {
  const s = loadSession(dir, id);
  if (s) saveSession(dir, { ...s, closed: true });
  removeStateFile(dir, id);
}

// A session's `.sub` directory, with everything in it. The path is the validated id and
// the literal suffix; a link in that place is unlinked, never followed out of the tree,
// and nothing below it is followed either (`rmSync` unlinks a link it meets).
function removeSub(dir: string, id: string): void {
  const sub = path.join(dir, `${id}.sub`);
  try {
    if (!ID.test(id)) return;
    if (fs.lstatSync(sub).isDirectory()) fs.rmSync(sub, { recursive: true, force: true });
    else fs.unlinkSync(sub);
  } catch { /* none, or already gone */ }
}

// The state file, the journal — plain or compressed by an archive — and the subagents'
// journals go together.
export function deleteSession(dir: string, id: string): void {
  try { fs.unlinkSync(fileOf(dir, id)); } catch { /* already gone */ }
  try { fs.unlinkSync(journalPath(dir, id)); } catch { /* none, or already gone */ }
  try { fs.unlinkSync(journalGzPath(dir, id)); } catch { /* none, or already gone */ }
  removeSub(dir, id);
  removeStateFile(dir, id);
}

// The `.sub` entries of a directory whose session has no state file and no journal —
// plain or compressed — beside it: what a deleted session or a crash leaves behind.
function orphanSubs(dir: string): string[] {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const out: string[] = [];
  for (const e of entries) {
    if (!isSubDir(dir, e)) continue;
    const id = e.name.slice(0, -'.sub'.length);
    if (fs.existsSync(path.join(dir, `${id}.json`)) || fs.existsSync(journalPath(dir, id)) || fs.existsSync(journalGzPath(dir, id))) continue;
    out.push(id);
  }
  return out;
}

// Whether the session's state file carries `archivedAt` — read from the file alone, so
// a sweep can ask it before taking any lock.
function isArchived(dir: string, id: string): boolean {
  try {
    const raw = JSON.parse(fs.readFileSync(fileOf(dir, id), 'utf8')) as { archivedAt?: unknown } | null;
    return typeof raw?.archivedAt === 'string' && raw.archivedAt !== '';
  } catch { return false; }
}

// Retention, swept at start, and only when the person asks for it: by default (0) a
// journal lives exactly as long as its session — a session that can still be opened
// keeps its evidence. With `days` set, a journal not written to for longer goes, with
// its subagents' journals, and its session, which stays, gets a note row saying so: a state file whose record is
// gone must not look like one that still has it. A journal whose session a live chat
// holds is left alone, and so is one whose state file never got written (a crash in
// the first moments of a session) until it is as old as any other. An archived
// session's journals — the `.log.jsonl.gz` its archive left — are the archive itself,
// and retention leaves them alone whatever their age: it is about what is still listed.
export function sweepJournals(root: string, days = JOURNAL_DAYS, now = Date.now()): number {
  if (!(days > 0)) return 0;
  let removed = 0;
  for (const dir of sessionDirs(root)) for (const n of namesIn(dir)) {
    const ext = journalExtOf(n);
    if (!ext) continue;
    const id = n.slice(0, -ext.length);
    if (!ID.test(id)) continue;
    if (isArchived(dir, id)) continue;
    const file = path.join(dir, n);
    let mtimeMs: number;
    try { mtimeMs = fs.statSync(file).mtimeMs; } catch { continue; }
    if (now - mtimeMs <= days * 24 * 60 * 60 * 1000) continue;
    // The session's lock is taken for the removal and the note, as a rename takes it:
    // a process opening the session meanwhile waits for neither, and one that holds it
    // is left alone.
    const token = makeLockToken();
    if (acquireLock(dir, id, token).status !== 'acquired') continue;
    try {
      try { fs.unlinkSync(file); removed++; } catch { continue; }
      removeSub(dir, id);
      const s = loadSession(dir, id);
      if (s) saveSession(dir, { ...s, messages: [...s.messages, { role: 'note', content: `Journal removed after ${days} days without a write (sessions.journalDays) — this session's full record is gone.` }] });
    } finally {
      releaseLock(dir, id, token);
    }
  }
  return removed;
}

// Keeps the newest `keep` of each project — each directory of the tree, the top level
// one of them; returns how many session files went. An archived session is never pruned
// and takes no place among the `keep`: retention counts only the sessions the list
// still shows, and an archive is kept whole until it is deleted. A session whose
// lock is currently HELD by a live process (this one or another) is left alone —
// deleting its file out from under a process still writing it would be a second
// way to lose data. A `.lock` whose session file is already gone (deleted just
// above, or by hand) is swept too, unless it is itself still held.
export function pruneSessions(root: string, keep = KEEP_SESSIONS): number {
  const byDir = new Map<string, SessionInfo[]>();
  const dirs = new Set<string>();
  for (const s of listSessions(root)) {
    dirs.add(s.dir);
    if (s.archived) continue;
    byDir.set(s.dir, [...(byDir.get(s.dir) ?? []), s]);
  }
  let removed = 0;
  for (const s of [...byDir.values()].flatMap((list) => list.slice(keep))) {
    if (isLockHeld(s.dir, s.id)) continue;
    deleteSession(s.dir, s.id);
    removed++;
  }
  for (const dir of sessionDirs(root)) {
    for (const id of orphanSubs(dir)) {
      if (isLockHeld(dir, id)) continue;
      removeSub(dir, id);
      dirs.add(dir);
    }
  }
  for (const dir of dirs) dropEmptyDirs(dir, root);
  for (const dir of sessionDirs(root)) for (const n of namesIn(dir)) {
    if (!n.endsWith('.lock')) continue;
    const id = n.slice(0, -'.lock'.length);
    if (!ID.test(id) || fs.existsSync(path.join(dir, `${id}.json`))) continue;
    if (isLockHeld(dir, id)) continue;
    try { fs.unlinkSync(path.join(dir, n)); } catch { /* already gone */ }
  }
  return removed;
}

// The last change is written at exit even if its debounced save has not fired. One
// process listener for every chat (a test boots the app many times) — `exitHooked`,
// not `atExit.size`, gates the `process.once`: a chat that unregisters (component
// unmount) brings the set back to empty, and re-arming on the next boot would add a
// second `process.once('exit', …)` listener that fires everything twice.
const atExit = new Set<() => void>();
let exitHooked = false;
export function flushOnExit(fn: () => void): () => void {
  if (!exitHooked) {
    exitHooked = true;
    process.once('exit', () => { for (const f of atExit) { try { f(); } catch { /* exiting */ } } });
  }
  atExit.add(fn);
  return () => { atExit.delete(fn); };
}
// The app's own exit path runs the hooks at once, before anything it waits on (remote
// plugins stopping): work that ends in that wait must find its conversation already
// closed, not saving into a session whose lock is gone. Each runs once; the process's
// `exit` finds none left.
export function runExitHooks(): void {
  for (const f of [...atExit]) {
    atExit.delete(f);
    try { f(); } catch { /* exiting */ }
  }
}
// A termination signal (SIGTERM, SIGHUP, SIGINT from outside — Ctrl+C in the app is a
// key) exits the way quitting does. Called before the app is rendered, this listener
// runs before flowtty's own, so the exit hooks run before its unmount; and with a
// listener of ours on the signal flowtty does not re-raise it.
export function exitOnSignals(onExit: () => void): void {
  for (const sig of ['SIGTERM', 'SIGHUP', 'SIGINT'] as const) process.on(sig, onExit);
}

// ─── Ownership lock ─────────────────────────────────────────────────────────────
// A session held by a live chat has a lock beside it, `<id>.lock` — `{ pid, host,
// token, at }`. `token` names a CHAT INSTANCE, not a process: two instances can live
// in one process (as the e2e tests do), so `process.pid` alone cannot tell them
// apart — the caller makes one token per chat (`makeLockToken`) and keeps it for the
// chat's life.
//
// A lock is OURS when its token matches. Otherwise it is HELD when its pid is alive
// on this host, or its host is not this one at all (a foreign host's pid cannot be
// checked, so it counts as held). Anything else — the owning process is gone — is
// STALE and is taken over. `acquireLock` is side-effect free on a held lock, so a
// caller that only wants to know (a `/resume` refusal, the start-up continue check)
// can call it directly rather than peeking first.
//
// A lock file that exists but will not parse — a `wx` create racing its own
// `writeFileSync` (the file exists with zero or partial bytes for an instant), or
// genuine corruption — is HELD while it is recent (`UNREADABLE_HELD_MS`, the same
// order of magnitude a create-then-write race could plausibly take) and STALE once
// it has sat there longer than that: nothing still racing to finish writing it
// would take this long, so it reads as abandoned rather than in-flight.
export interface LockInfo { pid: number; host: string; token: string; at: string }
export interface LockDeps {
  host?: string;                        // this machine's name; defaults to os.hostname()
  pidAlive?: (pid: number) => boolean;  // injectable for tests
}
export type LockOutcome =
  | { status: 'acquired' | 'ours' }
  | { status: 'held'; holder: LockInfo };

export const UNREADABLE_HELD_MS = 5000;
// What an unreadable lock's `holder` reads as — there is nothing real to report,
// but `LockOutcome`'s `held` case always carries one.
const UNREADABLE_HOLDER: LockInfo = { pid: 0, host: '', token: '', at: '' };

export function readLock(file: string): LockInfo | null {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<LockInfo>;
    if (raw && typeof raw.pid === 'number' && typeof raw.host === 'string' && typeof raw.token === 'string') return raw as LockInfo;
  } catch { /* missing or unreadable — the caller treats this like no lock at all */ }
  return null;
}

function statMtimeOrNull(file: string): number | null {
  try { return fs.statSync(file).mtimeMs; } catch { return null; }
}

// `process.kill(pid, 0)` sends no signal; it throws ESRCH when the pid is gone and
// EPERM when it exists but belongs to someone else — EPERM still means alive.
// Whether a process of this host is alive (a pid that exists but is not ours to signal
// counts as alive).
export function defaultPidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

function writeLock(file: string, info: LockInfo): boolean {
  try {
    fs.writeFileSync(file, JSON.stringify(info), { mode: 0o600, flag: 'wx' });
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  }
}

// Classifies whatever is at `file` right now, without ever writing or unlinking.
// `token`/`host`/`pidAlive` decide ours vs. held for a readable lock; a readable
// lock with a dead pid on our own host, or an unreadable one old enough, reads as
// `'stale'`, which the caller decides what to do with.
function classifyLock(file: string, token: string, host: string, pidAlive: (pid: number) => boolean): LockOutcome | 'stale' {
  const lock = readLock(file);
  if (lock) {
    if (lock.token === token) return { status: 'ours' };
    if (lock.host !== host || pidAlive(lock.pid)) return { status: 'held', holder: lock };
    return 'stale'; // a dead pid on our own host
  }
  const mtimeMs = statMtimeOrNull(file);
  if (mtimeMs !== null && Date.now() - mtimeMs <= UNREADABLE_HELD_MS) return { status: 'held', holder: UNREADABLE_HOLDER };
  return 'stale'; // gone, or unreadable and old enough to be abandoned
}

export function acquireLock(dir: string, id: string, token: string, deps: LockDeps = {}): LockOutcome {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = lockPath(dir, id);
  const host = deps.host ?? os.hostname();
  const pidAlive = deps.pidAlive ?? defaultPidAlive;
  const info: LockInfo = { pid: process.pid, host, token, at: new Date().toISOString() };

  if (writeLock(file, info)) return { status: 'acquired' };
  const first = classifyLock(file, token, host, pidAlive);
  if (first !== 'stale') return first;

  // Stale — take over, once.
  try { fs.unlinkSync(file); } catch { /* raced away already */ }
  if (writeLock(file, info)) return { status: 'acquired' };
  const second = classifyLock(file, token, host, pidAlive);
  // A second race in the same call is vanishingly rare; never falsely report
  // "acquired" when our own write did not actually land.
  return second === 'stale' ? { status: 'held', holder: readLock(file) ?? UNREADABLE_HOLDER } : second;
}

// Unlinks only when the token is ours — releasing a lock we do not hold would tear
// down someone else's ownership.
export function releaseLock(dir: string, id: string, token: string): void {
  const lock = readLock(lockPath(dir, id));
  if (lock?.token === token) { try { fs.unlinkSync(lockPath(dir, id)); } catch { /* already gone */ } }
}

// Read-only: whether a session's lock is currently held by a live process — ours or
// another's, this host or (as far as it can tell) a foreign one. Never creates,
// unlinks or otherwise touches the lock file; what `pruneSessions` uses to leave a
// still-open session alone.
function isLockHeld(dir: string, id: string): boolean {
  // No token of our own to check against — `''` never matches a real one, so
  // 'ours' reads the same as 'held' here: either way, something live owns it.
  return classifyLock(lockPath(dir, id), '', os.hostname(), defaultPidAlive) !== 'stale';
}

// One per chat instance, made once and kept for its life — not per process (see the
// section comment above).
export function makeLockToken(): string {
  return crypto.randomUUID();
}

// Read-only: whose a session is right now, for a list to say — `ours` (this token's),
// `held` (another live chat's, here or on another host), `free` (no lock, or a stale
// one). Never creates, unlinks or touches the lock file. `here` is never returned: it is
// how the chat marks a session its process holds that is not the one on screen (one
// left while its background tasks run), from its registry.
export type LockState = 'free' | 'ours' | 'held' | 'here';
export function lockState(dir: string, id: string, token: string, deps: LockDeps = {}): LockState {
  const c = classifyLock(lockPath(dir, id), token, deps.host ?? os.hostname(), deps.pidAlive ?? defaultPidAlive);
  return c === 'stale' ? 'free' : c.status === 'held' ? 'held' : 'ours';
}

// Renames a session that no chat holds: the lock is taken for the write and released
// after it, so a process opening the session meanwhile waits for neither. A session
// another process holds is left alone (its next save would find the disk changed and
// fork), and so is this token's own — its chat writes its own title. `updatedAt` stays
// as it was: a rename does not move a session up the list. The write goes through
// `loadSession`/`saveSession`, as `closeSession` does, so it bumps `rev`.
export type RenameOutcome = 'renamed' | 'held' | 'ours' | 'missing';
export function renameSession(dir: string, id: string, title: string, token: string, deps: LockDeps = {}): RenameOutcome {
  const lock = acquireLock(dir, id, token, deps);
  if (lock.status === 'held') return 'held';
  if (lock.status === 'ours') return 'ours';
  try {
    const s = loadSession(dir, id);
    if (!s) return 'missing';
    saveSession(dir, { ...s, title: cutTitle(title) });
    return 'renamed';
  } finally {
    releaseLock(dir, id, token);
  }
}

// Deletes a session that no chat holds, and the lock taken to do it. A session another
// process holds, and this token's own, are never deleted.
export type RemoveOutcome = 'deleted' | 'held' | 'ours';
export function removeSession(dir: string, id: string, token: string, deps: LockDeps = {}): RemoveOutcome {
  const lock = acquireLock(dir, id, token, deps);
  if (lock.status === 'held') return 'held';
  if (lock.status === 'ours') return 'ours';
  try {
    deleteSession(dir, id);
    return 'deleted';
  } finally {
    releaseLock(dir, id, token);
  }
}

// ─── Archive ────────────────────────────────────────────────────────────────────
// Archiving takes a session out of the list and leaves every file where it lies: the
// state file gains `archivedAt` — `rev`, `updatedAt` and the messages untouched, so
// unarchiving opens the session exactly as it was, in the same place in the list — and
// each journal, the session's own and every `<id>.sub/*.log.jsonl`, is compressed
// beside itself as `.log.jsonl.gz`. Nothing changes directory: the lock and the `.sub`
// never part from the state file.
//
// The order of the writes is what makes a crash resumable. The journals are compressed
// first, then the `<id>.state.json` mirror goes (`removeStateFile` — a live chat's
// snapshot of a session no chat runs), and `archivedAt` is patched in LAST: a crash
// before it leaves the session listed with its journals already compressed, and the
// next archive finds no plain journal to compress and finishes the patch.
// `unarchiveSession` runs the same order backwards — the journals are restored first
// and the stamp dropped last — so an `archivedAt` on disk always means an archive to
// complete.
//
// Refused as a remove is: a session another process holds (`held`) and this token's
// own (`ours`) are left alone; an `archivedAt` already on disk leaves the state file
// written not at all, and the journals are compressed once more — a crash between
// unarchive's restore and its stamp deletion is repaired by the next archive. An
// archived session's journals are therefore the `.gz`, and only those.

// One journal compressed where it lies: the gzip lands in `<file>.gz.tmp`, is renamed
// to `<file>.gz`, and the source is unlinked only after the rename. A source that is
// not there is a journal already compressed — re-running after a crash costs nothing.
function gzipJournalFile(file: string): void {
  let bytes: Buffer;
  try { bytes = fs.readFileSync(file); } catch { return; }
  const tmp = `${file}.gz.tmp`;
  fs.writeFileSync(tmp, zlib.gzipSync(bytes), { mode: 0o600 });
  fs.renameSync(tmp, `${file}.gz`);
  try { fs.unlinkSync(file); } catch { /* already gone */ }
}

// The inverse of `gzipJournalFile`, on the same plain-journal path: `<file>.gz` is
// inflated into a temp file renamed to `<file>`, and the archive is unlinked after. A
// journal with no `.gz` beside it is already restored.
function gunzipJournalFile(file: string): void {
  let bytes: Buffer;
  try { bytes = fs.readFileSync(`${file}.gz`); } catch { return; }
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, zlib.gunzipSync(bytes), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.unlinkSync(`${file}.gz`); } catch { /* already gone */ }
}

// The journals in a session's `<id>.sub` directory, as full paths, by the extension
// they carry — the plain ones an archive compresses, or the `.gz` ones it restores. A
// `.sub` that is not a plain directory (a link, a file) holds none of ours.
function subJournalFiles(dir: string, id: string, ext: string): string[] {
  const sub = path.join(dir, `${id}.sub`);
  try {
    if (!fs.lstatSync(sub).isDirectory()) return [];
    return fs.readdirSync(sub, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(ext))
      .map((e) => path.join(sub, e.name));
  } catch { return []; }
}

function compressJournals(dir: string, id: string): void {
  gzipJournalFile(journalPath(dir, id));
  for (const file of subJournalFiles(dir, id, JOURNAL_EXT)) gzipJournalFile(file);
}

function restoreJournals(dir: string, id: string): void {
  gunzipJournalFile(journalPath(dir, id));
  for (const file of subJournalFiles(dir, id, JOURNAL_GZ_EXT)) gunzipJournalFile(file.slice(0, -'.gz'.length));
}

export type ArchiveOutcome = 'archived' | 'held' | 'ours' | 'missing';
export function archiveSession(dir: string, id: string, token: string, deps: LockDeps = {}): ArchiveOutcome {
  const lock = acquireLock(dir, id, token, deps);
  if (lock.status === 'held') return 'held';
  if (lock.status === 'ours') return 'ours';
  try {
    const file = fileOf(dir, id);
    const raw = readSessionFile(file);
    if (!raw) return 'missing';
    if (typeof raw.archivedAt === 'string' && raw.archivedAt) {
      compressJournals(dir, id); // a plain journal left by an interrupted unarchive
      return 'archived';
    }
    compressJournals(dir, id);
    removeStateFile(dir, id);
    writeSessionFile(file, { ...raw, archivedAt: new Date().toISOString() });
    return 'archived';
  } finally {
    releaseLock(dir, id, token);
  }
}

export type UnarchiveOutcome = 'unarchived' | 'held' | 'ours' | 'missing' | 'not-archived';
export function unarchiveSession(dir: string, id: string, token: string, deps: LockDeps = {}): UnarchiveOutcome {
  const lock = acquireLock(dir, id, token, deps);
  if (lock.status === 'held') return 'held';
  if (lock.status === 'ours') return 'ours';
  try {
    const file = fileOf(dir, id);
    const raw = readSessionFile(file);
    if (!raw) return 'missing';
    if (typeof raw.archivedAt !== 'string' || !raw.archivedAt) return 'not-archived';
    restoreJournals(dir, id);
    const body: Record<string, unknown> = { ...raw };
    delete body.archivedAt;
    writeSessionFile(file, body);
    return 'unarchived';
  } finally {
    releaseLock(dir, id, token);
  }
}

// Moves a session — from the picker, into another project's mirror directory
// (`projectHome`) — that no chat holds: the lock is taken FIRST, so a process with the
// session open (this token's own included — 'ours' means this very chat, refused the
// same way rename/remove refuse it) never has its files moved from under it, and
// released after, at the SOURCE (the file is gone from there by then). "Already here"
// is judged by the directory (`dir` against `projectHome(root, project)`), not the
// file's own `project` field — the field is patched before the file itself moves (see
// below), so a retry after a crash must not read that patched value as "done". An
// archived session is refused (`archived`): it stays where its archive lies.
//
// The state file is what makes a session findable — `listSessions`/`sessionRows` walk
// the tree by `.json` name — so it is the ONE thing whose location changes, and it
// changes in ONE `renameSync` call, last, after everything else that belongs beside it
// is already at the destination (or was, from an earlier attempt this one resumes):
//   1. `project` is patched into the file IN PLACE, at the SOURCE (tmp + rename, same
//      directory — already atomic on its own, and idempotent: written again with the
//      same value, a retry costs nothing extra), every other field untouched (a plain
//      parse-patch-write, not `saveSession`, which would also re-trim the screen and
//      bump `rev` — a move is not a content edit).
//   2. The journal moves to the destination, and a `.sub` directory beside it (the
//      subagents' journals) right after it — each skipped if already there, so a resumed
//      move never re-links or re-renames what an earlier, interrupted attempt already
//      placed. A `.sub` is moved only to a destination that already holds its journal;
//      a session with no journal there has it move after the state file (step 3), so a
//      `.sub` at the destination always has a journal or a state file beside it, and is
//      never taken for an orphan.
//   3. The state file itself moves, `renameSync(file, destFile)` — the one moment its
//      name changes at all, so exactly one `<id>.json` for this id exists at every
//      instant: a crash before this line leaves it, patched, still at the source,
//      journal (and `.sub`, with one) already at the destination waiting for it; a crash
//      after leaves it at the destination, whole. Never two, never none, never a state
//      file without its journal. The one thing a failure can strand: the `.sub` of a
//      session with NO journal, when its own rename fails or the process dies between
//      the two renames — it stays at the source with nothing beside it, and the next
//      prune removes it as an orphan. `exists` (destFile already there) refuses rather than
//      picking a side — it is checked before step 1 ever touches anything.
export type MoveOutcome = 'moved' | 'held' | 'ours' | 'missing' | 'here' | 'exists' | 'archived';
export function moveSessionToProject(dir: string, id: string, root: string, project: string | null, token: string, deps: LockDeps = {}): MoveOutcome {
  const dest = projectHome(root, project);
  if (path.resolve(dir) === path.resolve(dest)) return 'here';
  const lock = acquireLock(dir, id, token, deps);
  if (lock.status === 'held') return 'held';
  if (lock.status === 'ours') return 'ours';
  try {
    const file = fileOf(dir, id);
    const raw = readSessionFile(file);
    if (!raw) return 'missing';
    // An archived session stays where its archive lies: its journals are compressed
    // beside the state file that names them, and a move would part them.
    if (typeof raw.archivedAt === 'string' && raw.archivedAt) return 'archived';
    const destFile = fileOf(dest, id);
    if (fs.existsSync(destFile)) return 'exists';
    // 1. Patch `project` in place, at the source. `redactDeep` is the same backstop
    //    `saveSession` writes through (./secrets.ts) — the content here came from an
    //    earlier `saveSession` and should already be clean, but a move is still a
    //    write, and the one place it patches (`project`, a directory path) can never
    //    itself be a secret, so this never loses anything real.
    const body: Record<string, unknown> = { ...raw };
    if (project) body.project = project; else delete body.project;
    writeSessionFile(file, body);
    fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
    // 2. The journal and `.sub`, before the state file — resumable: each moves only
    //    if the destination does not already have it.
    const jrnl = journalPath(dir, id);
    const destJrnl = journalPath(dest, id);
    if (fs.existsSync(jrnl)) {
      if (!fs.existsSync(destJrnl)) fs.linkSync(jrnl, destJrnl);
      fs.unlinkSync(jrnl);
    }
    // The state file's mirror follows too. No live chat can be moved (it holds the lock),
    // so the mirror the writer would move itself never gets the chance: one left by a
    // crashed run, or written just before its session was put away, would stay in the
    // directory the session left — invisible to a watcher, and blocking its pruning.
    moveStateFile(dir, dest, id);
    const sub = path.join(dir, `${id}.sub`);
    const destSub = path.join(dest, `${id}.sub`);
    const moveSub = () => { if (fs.existsSync(sub) && !fs.existsSync(destSub)) fs.renameSync(sub, destSub); };
    const journalThere = fs.existsSync(destJrnl);
    if (journalThere) moveSub();
    // 3. The state file, last — the only step that makes the move visible.
    fs.renameSync(file, destFile);
    if (!journalThere) moveSub();
    return 'moved';
  } finally {
    releaseLock(dir, id, token);
  }
}
