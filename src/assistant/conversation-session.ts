// The session a conversation is saved as (src/assistant/sessions.ts): its id and its
// ownership lock, the state file and its fork, the journal (src/assistant/journal.ts).
// Functions over a Conversation, which holds the state; its methods call them.
import fs from 'node:fs';
import type { ToolRun } from './agent.js';
import { confirmFor, scopePolicyOf, type ConfirmWrite } from './confirm-policy.js';
import { appendJournal, callEndEvent, callStartEvent, readJournal, readJournalSince, rowOf, type JournalEvent } from './journal.js';
import { createRecallState, saveRecallState } from './recall.js';
import { capReasoning } from './reasoning-cap.js';
import {
  SESSION_VERSION, acquireLock, childRead, journalPath, newSessionId, projectHome, projectOf, releaseLock, saveSession,
  sessionFingerprint, sessionFingerprintsEqual, sessionTitle, subJournalPath, type SavedChild, type Session, type SessionFingerprint,
} from './sessions.js';
import { retryWait } from './conversation-turn.js';
import { SLEEPING_MAX } from './child-schedule.js';
import { askClock } from './child-ask-guard.js';
import { wholeOrDefault } from './rounds.js';
import { historyTurnStarts } from './heavy-window.js';
import { emptyProject } from './project-instructions.js';
import type { RetryInfo } from './llm-retry.js';
import { autoRestored } from './auto.js';
import { shellAutoRun, shellRoots } from './shell.js';
import { leakBytes, leakCountsOn, leakNoJournalWalk, leakRegister } from './leak-counts.js';
import { stripToolMarkup } from './tool-markup.js';
import type { ChatMessage, TokenUsage } from './agent.js';
import { recordUsage } from './usage-recorder.js';
import { NESTED_WITHHELD, type ChatMsg, type ChildSpec } from './conversation-types.js';
import type { Conversation } from './conversation.js';

// The fingerprint of a session nothing has been read or written for yet — the value
// `sessionFingerprint` reads back for a file that does not exist.
export const NO_FILE: SessionFingerprint = { rev: 0, mtimeMs: 0, size: 0 };

// Something the person said or did: a message, or a `!command` they ran. `keepPersonWork`
// asks it — whether the conversation has begun with the person's own words already.
export const personSpoke = (role: string) => role === 'user' || role === 'shell';
// What counts as the person having spoken, enough to keep: a message, a `!command` they
// ran, or a `/btw` aside (its question row and its answer row are that exchange). A note
// is furniture, not speech. Both gates that ask it read this: the save (writeSession,
// below) and `/export` (src/plugins/assistant.ts).
export const keepSpoke = (role: string) => personSpoke(role) || role === 'btw' || role === 'btw-answer';

// A session belongs to the project it started in (sessions.ts, `projectOf`), decided
// when it gets its id and kept for its life; its files live in that project's directory
// (`projectHome`). `homes` knows the directory of every session this conversation has
// held — a turn, a `!command` or a background task still writing to one it has left
// finds its journal by it.
const homeOf = (c: Conversation, id: string): string | null => c.homes.get(id) ?? null;

// Where the shell is now, as a project.
export const projectHere = (c: Conversation): string | null =>
  projectOf(c.shell.cwd(), shellRoots(c.deps.config() as Parameters<typeof shellRoots>[0]));

// The project the lists open on: this conversation's session's, once it has one; else
// where the shell is — the memory's, the workspace's and the lists' project.
// A child's is its parent's, whatever directory its shell moves to (`inheritedProject`).
export const currentProject = (c: Conversation): string | null =>
  (c.inheritedProject !== undefined ? c.inheritedProject : c.sessionId ? c.sessionProject : projectHere(c));

// A session gets its id — and its lock — when it first has something to keep: its
// first save, or the first thing its journal records. Its project is decided here too,
// and never again: the conversation's own (`inheritedProject`) when one is set — a child
// keeps its parent's, and a run launched without a project keeps none — else where the
// shell is at that moment.
export function ensureSessionId(c: Conversation): string {
  if (!c.sessionId) {
    c.sessionId = newSessionId(); c.createdAt = new Date().toISOString(); c.fingerprint = NO_FILE;
    // The project is the conversation's — its workspace and memory too — with or
    // without a sessions directory to keep it in.
    let project: string | null = null;
    if (c.inheritedProject !== undefined) project = c.inheritedProject;
    else { try { project = projectHere(c); } catch { /* no project — the top level */ } }
    c.sessionProject = project;
    const dir = c.deps.sessionsDir();
    if (dir) {
      const home = projectHome(dir, project);
      c.homes.set(c.sessionId, home);
      acquireLock(home, c.sessionId, c.deps.lockToken); // a fresh id — nothing else could hold it
    }
  }
  return c.sessionId;
}

// Work the person starts with no message of its own (a subagent, from a conversation
// nobody has spoken in): the conversation becomes a saved session the way a first message
// would make it. The line the person typed is the first row of theirs, which gives the
// session its id, its lock and a journal with a start line; the save follows, so a state
// file stands beside that journal. Where the person has spoken already, the session
// exists and nothing is added. Returns the session's journal id.
export function keepPersonWork(c: Conversation, line: string): string {
  if (c.sessionId && c.currentRows().some((m) => personSpoke(m.role))) return c.sessionId;
  c.journal({ t: 'row', role: 'user', text: line }, { person: true });
  c.setRows((cur) => [...cur, { role: 'user', content: line }]);
  c.persist();
  return ensureSessionId(c);
}

export function releaseLockOf(c: Conversation): void {
  const home = homeOf(c, c.sessionId);
  if (home && c.sessionId) releaseLock(home, c.sessionId, c.deps.lockToken);
}

// The children a save writes (`Session.children`): each direct child whose whole subtree
// sleeps, as the file's `SavedChild` — its task, its owner, the journal its lines follow,
// the model history its next turn replays, and the messages waiting in its queue with
// who wrote each. Below it, the child's own sleeping subtree, the same shape one level
// down (the predicate above guarantees every one of them sleeps). A child whose subtree
// RUNS is mid-work state between one round and the next: nothing in a file can claim its
// run, and a save that parked it mid-turn would lie. Such a child keeps the save honest
// by staying out of it — the park save never sees one (`quiescent`, ../registry.ts).
export function savedChildren(c: Conversation): SavedChild[] {
  const out: SavedChild[] = [];
  for (const child of c.children) {
    if (!child.idle || child.hasWorkingChildren) continue;
    const kids = savedChildren(child);
    out.push({
      key: child.key,
      label: child.label,
      kind: child.kind as SavedChild['kind'],
      by: child.spawnedBy ?? 'model',
      task: child.task,
      ...(child.model ? { model: child.model } : {}),
      ...(child.preloadText ? { preloadText: child.preloadText } : {}),
      ...(child.subJournalId ? { subJournalId: child.subJournalId } : {}),
      queue: child.queue.map((q) => ({ text: q.text, by: q.by ?? 'person' })),
      messages: child.api.slice(),
      ...(kids.length ? { children: kids } : {}),
    });
  }
  return out;
}

// The saved subtree maps onto the live rules before any of it is built: every node's
// depth under `ai.subagentDepth`, and at most SLEEPING_MAX sleeping children per parent
// (the live ones beside the rows at the build's root, the saved ones below it). A tree
// that does not fit is never built HALF — a parent rebuilt without its child is the very
// lie the file exists to stop. The answer names the first clash.
function subtreeFits(rows: readonly SavedChild[], parentDepth: number, sleepingHere: number, max: number): string | null {
  if (sleepingHere + rows.length > SLEEPING_MAX) return `over the ${SLEEPING_MAX} sleeping children`;
  for (const row of rows) {
    if (parentDepth + 1 > max) return `deeper than ai.subagentDepth (${max})`;
    const bad = subtreeFits(row.children ?? [], parentDepth + 1, 0, max);
    if (bad) return bad;
  }
  return null;
}

// The sleeping children a session was saved with, rebuilt under the restored
// conversation: each is started through the child machinery (`startChild`) with what the
// file kept — its task, its model, its model history, the messages waiting in its queue
// (each going out under its own author's frame) and, one level down at a time, its saved
// subtree — and a message then wakes one (./conversation.ts, `receive`). The rebuilt
// children are counted as any sleeping ones: the cap reads the live set, so a load makes
// no room a start never had. A row whose whole subtree does not fit is dropped WHOLE with
// one log line naming it — never a tree rebuilt missing a node. A conversation that
// already holds children keeps them — one child set per conversation, never a merge of two.
function restoreChildren(c: Conversation, saved: readonly SavedChild[] | undefined): void {
  if (!saved?.length || c.children.size) return;
  const max = wholeOrDefault((c.deps.config().ai as { subagentDepth?: unknown } | undefined)?.subagentDepth, 2, 1);
  for (const row of saved) {
    // Every row is read as the file's is: a `Session` the caller built by hand is
    // checked the same way a state file is.
    const ok = childRead(row);
    if (!ok) continue;
    const sleeping = [...c.children].filter((x) => x.idle).length;
    const why = subtreeFits([ok], c.depth, sleeping, max);
    if (why) { c.deps.pushLog(`[session] children not restored: «${ok.label}» — its tree does not fit (${why})`); continue; }
    restoreNode(c, ok, c.sessionId ?? '');
  }
}

// One saved row and its subtree, depth first. `startChild`'s restore parameter asks for
// the record to continue silently — never a `ChildSpec` field, which a tool call builds
// (a model-supplied journal id must not point another child's lines at a file). A row
// that came from a save made before a subagent kept its journal id mints a file of its
// own, said on the log once for the row; the journal itself stays silent either way.
function restoreNode(parent: Conversation, row: SavedChild, journalId: string): void {
  const spec: ChildSpec = { kind: row.kind, label: row.label, prompt: row.task, by: row.by, ...(row.model ? { model: row.model } : {}), ...(row.preloadText ? { preloadText: row.preloadText } : {}) };
  const started = parent.startChild(spec, journalId, { subJournalId: row.subJournalId });
  if ('refused' in started) { parent.deps.pushLog(`[session] child not restored: «${row.label}» — ${started.refused}`); return; }
  if (row.kind === 'subagent' && !row.subJournalId) parent.deps.pushLog(`[session] no saved journal id for «${row.label}» — its lines start a file of their own`);
  started.child.api = row.messages.slice();
  // A child's history is read in under the same heavy window as the session's: the places
  // its newest turns begin at are seeded from its own messages, and the data past the
  // window is let go here rather than at the child's first turn's end — a restored child
  // is never an unbounded tail of heavy fields (./heavy-window.ts `historyTurnStarts`).
  started.child.apiStarts = historyTurnStarts(started.child.api);
  started.child.shedHeavy();
  if (row.queue.length) started.child.queue = row.queue.map((q) => ({ text: q.text, by: q.by }));
  for (const kid of row.children ?? []) restoreNode(started.child, kid, journalId);
  started.child.rest();
}

// What a save writes depends on whether anybody draws the conversation. With a port
// attached it is the list as the chat last drew it, and the draft the port holds. With
// none (a conversation kept loaded without a view) nothing draws, so the drawn list may
// lag a row that landed since: it is the conversation's own `messages`
// (`Conversation.currentRows`) and the draft it kept when it was detached.
export function snapshotSession(c: Conversation): Session {
  ensureSessionId(c);
  const rows = c.currentRows() as Record<string, unknown>[];
  if (!c.title) c.title = sessionTitle(rows);
  const promises = c.plan.promises();
  const children = savedChildren(c);
  return {
    version: SESSION_VERSION, id: c.sessionId, title: c.title, createdAt: c.createdAt, updatedAt: new Date(askClock.now()).toISOString(),
    messages: rows, api: c.api as unknown as Record<string, unknown>[],
    summary: c.summary, plan: c.plan.snapshot(), usage: c.usage,
    ...(promises.length ? { promises } : {}),
    ...(c.verdicts.length ? { verdicts: c.verdicts } : {}),
    ...(c.outcome ? { outcome: c.outcome } : {}),
    ...(c.runSource ? { source: c.runSource } : {}),
    ...(children.length ? { children } : {}),
    // What the field holds, as a session keeps it: a /command, a !command or a bang
    // level is being run, not drafted (the chat's `ViewPort.draft`).
    prompts: c.prompts.slice(-100), draft: c.port ? c.port.draft() : c.keptDraft,
    shellCwd: c.shell.saved(),
    recentCwd: c.shell.recents(),
    tools: c.toolSet.names(),
    // Refs only — a path and a hash per image, never its bytes.
    images: [...c.images.values()], imageSeq: c.imageSeq,
    recall: saveRecallState(c.recall),
    ...(c.autoMode !== 'ask' ? { autoMode: c.autoMode } : {}), // `ask` is the absence of the field
    ...(c.skillsList ? { skillsList: c.skillsList } : {}),
    // A named model is the session's choice; whitespace is no model at all, as on the read.
    ...(typeof c.model === 'string' && c.model.trim() ? { model: c.model.trim() } : {}),
    // A named thinking level the same way (./thinking.ts); absent — the model's own.
    ...(typeof c.effort === 'string' && c.effort.trim() ? { effort: c.effort.trim() } : {}),
    closed: false, // written means in use — a resumed cleared session is open again
    project: c.sessionProject,
    // The lens the session was started under (`/new @@<scope>`); absent — the chat's own
    // shape. A child's scope is not its session's (it is saved under its parent's name),
    // and a pipeline run's lens is its agent file's, not the session's.
    ...(c.kind === 'session' && !c.runSource && c.scope ? { scope: c.scope } : {}),
    ...(c.answeredAt ? { answeredAt: c.answeredAt } : {}),
    ...(c.seenAt ? { seenAt: c.seenAt } : {}),
  };
}

// ── The journal (src/assistant/journal.ts) ── one line per event, appended as it
// happens. Events before the session has an id (a note said at start, the memory note
// after /clear) wait in `journalBuf` for the first thing the person says or runs, which
// gives it one — a start with nothing said leaves no journal. A session opened from a
// state file with no journal beside it (saved before journals, or its journal swept by
// retention) brings the rows it holds into the journal it starts (`journalImport`),
// marked `imported`. `forkedTo` redirects an id a fork left to the fork. A child has a
// file of its own only where the session has a home for it (see "A subagent's journal"
// below): its lines go through its `journalRoute`, to that file or to its parent's journal.
export function journalTo(c: Conversation, from: string, ev: JournalEvent): void {
  if (c.journalRoute) { c.journalRoute(ev); return; }
  let id = from;
  for (let i = 0; i < 64 && c.forkedTo.has(id); i++) id = c.forkedTo.get(id)!;
  if (!c.deps.sessionsDir() || !id) return;
  const home = homeOf(c, id);
  if (!home) { c.deps.pushLog(`[session] journal not written: no directory known for ${id}`); return; }
  try { appendJournal(journalPath(home, id), ev); }
  catch (e) { c.deps.pushLog(`[session] journal not written: ${(e as Error).message}`); }
}

// ── A subagent's journal ── `<home>/<sessionId>.sub/<id>.log.jsonl`, in the home of the
// session at the root of the tree, flat whatever the depth. Its first line says whose it
// is; every line of the subagent's own follows, and a task or subagent below it writes its
// lines into the nearest file above (a task has none). The root's home and id are read at
// each write: a session moved to another project, or forked, is found wherever it lies.
const rootOf = (c: Conversation): Conversation => { let r = c; while (r.parent) r = r.parent; return r; };
const rootJournal = (c: Conversation): { home: string; id: string } | null => {
  const root = rootOf(c);
  if (!root.sessionId || !root.deps.sessionsDir()) return null;
  const home = homeOf(root, root.sessionId);
  return home ? { home, id: root.sessionId } : null;
};

// An id for a subagent's file, not taken in the `.sub` directory of the session `c` belongs
// to; null where that session has no home (sessions off, or nothing said yet).
export function newSubJournalId(c: Conversation): string | null {
  const at = rootJournal(c);
  if (!at) return null;
  for (;;) {
    const id = newSessionId();
    if (!fs.existsSync(subJournalPath(at.home, at.id, id))) return id;
  }
}

// The journal id of the conversation whose file a line of `c`'s lands in: the nearest
// subagent above with a file, else the session.
const ownerId = (c: Conversation): string => {
  for (let up = c.parent; up; up = up.parent) if (up.subJournalId) return up.subJournalId;
  return rootOf(c).sessionId;
};

// One line into the subagent's own file (none: just the file's first line, which is
// written whenever the file is not there yet). After its closing `end` (the stop) no further `end` is written:
// it is the only `end` of the file. A call already under way when the subagent stops may
// write its `call` line after it.
export function journalToOwnFile(c: Conversation, ev: JournalEvent | null): void {
  const at = rootJournal(c);
  if (!c.subJournalId || !at) return;
  if (ev && c.subJournalStopped && ev.t === 'end') return;
  try {
    const file = subJournalPath(at.home, at.id, c.subJournalId);
    if (file !== c.subJournalFile) {
      if (!fs.existsSync(file)) appendJournal(file, { t: 'start', id: c.subJournalId, parent: ownerId(c), root: at.id, label: c.label, by: c.spawnedBy ?? 'model', ...(c.agent ? { agent: c.agent.id, source: c.agent.source, path: c.agent.path, hash: c.agent.hash } : {}) });
      c.subJournalFile = file;
    }
    if (ev) appendJournal(file, ev);
  } catch (e) { rootOf(c).deps.pushLog(`[session] journal not written: ${(e as Error).message}`); }
}

// The rows of the journal a conversation's own lines land in — the file `journalTo`
// writes to for `from`, or a subagent's own file — read as the file stands at the call:
// a claim's receipt answers against the record as it was written (./receipts.ts). A
// child that keeps no file routes its lines into a journal above and reads there; where
// nothing journals there are no rows, and a reference resolves to nothing.
//
// What a conversation already read of a file it keeps: the journal is append-only, so
// the next read of the same file walks only the lines it gained (readJournalSince) —
// a `todo` call's every claim check would otherwise re-parse the whole record. A file
// that shrank (rewritten) is read whole again. The rows returned are a copy — the cache
// is not the caller's to change.
//
// The walk keeps a TAIL of the file: a session left open all day appends without bound,
// and the whole walked record — the journal's tool output in the rows' `text` — would sit
// in RAM for the life of the conversation (docs/internal/agents/leak-2-measurement.md).
// The newest rows answer the calls and receipts of recent work; a caller that needs an
// older row has it read from the file whole (`journalRowsWholeTo`), so nothing on disk is
// ever answered as nothing.
export const JOURNAL_WALK_TAIL = 2000;
// The tail's other half. Rows are not a byte bound: one `call-out` row carries up to
// JOURNAL_LINE_MAX, and a heavy session's output sits in a few such rows, so a row count
// alone leaves the bytes it holds unbounded. The tail is bounded in bytes too, per file —
// the size the measurement reads it in (docs/internal/agents/leak-2-measurement.md).
export const JOURNAL_WALK_MAX_BYTES = 8 * 1024 * 1024;
type Walk = { size: number; rows: JournalEvent[]; sizes: number[]; bytes: number };
const journalWalked = new WeakMap<Conversation, Map<string, Walk>>();
// The counted reading's handle on the maps above (`FLOW_ASSIST_LEAK_COUNTS=1`,
// src/assistant/leak-counts.ts): the WeakMap cannot be walked from outside, so each map it
// makes is registered here weakly as it appears and the reading counts it per file.
const journalWalkedSeen = new Set<WeakRef<Map<string, Walk>>>();
function journalWalkedReading(): unknown {
  const per: Array<{ file: string; rows: number; walkedBytes: number; fileBytes: number }> = [];
  for (const ref of journalWalkedSeen) {
    const byFile = ref.deref();
    if (!byFile) { journalWalkedSeen.delete(ref); continue; }
    for (const [file, hit] of byFile) per.push({ file: file.slice(-60), rows: hit.rows.length, walkedBytes: leakBytes(hit.rows), fileBytes: hit.size });
  }
  return {
    files: per.length,
    rowsTotal: per.reduce((n, f) => n + f.rows, 0),
    walkedBytes: per.reduce((n, f) => n + f.walkedBytes, 0),
    per,
  };
}
// A row's size as the walk counts it — the JSON the reading counts, in bytes.
function rowBytes(row: JournalEvent): number {
  try { return Buffer.byteLength(JSON.stringify(row) ?? '', 'utf8'); } catch { return 0; }
}
// Oldest dropped first: over the row tail or over the byte ceiling, the front goes. The
// newest row is always kept, however large — the walk answers what just arrived.
function trimWalk(w: Walk): void {
  let drop = 0;
  while (w.rows.length - drop > 1 && (w.rows.length - drop > JOURNAL_WALK_TAIL || w.bytes > JOURNAL_WALK_MAX_BYTES)) {
    w.bytes -= w.sizes[drop]!;
    drop++;
  }
  if (!drop) return;
  w.rows.splice(0, drop);
  w.sizes.splice(0, drop);
}
// The walk of a file read whole.
function walked(rows: JournalEvent[], size: number): Walk {
  const sizes = rows.map(rowBytes);
  const w: Walk = { size, rows, sizes, bytes: sizes.reduce((n, b) => n + b, 0) };
  trimWalk(w);
  return w;
}
// The rows a file gained since the walk last read it.
function appended(w: Walk, delta: JournalEvent[], size: number): void {
  for (const row of delta) {
    const b = rowBytes(row);
    w.rows.push(row);
    w.sizes.push(b);
    w.bytes += b;
  }
  w.size = size;
  trimWalk(w);
}
// A journal read as it stands; a read that fails says so in the log, as a write that
// fails does. A journal that is simply not there yet is nothing to report.
function journalFileRows(c: Conversation, file: string | null, read: () => JournalEvent[] | null): JournalEvent[] {
  const rows = read();
  if (rows === null && file && fs.existsSync(file)) c.deps.pushLog(`[session] journal not read: ${file}`);
  return rows ?? [];
}
export function journalRowsTo(c: Conversation, from: string): JournalEvent[] {
  try {
    const file = journalFileOf(c, from);
    const fileRows = (read: () => JournalEvent[] | null): JournalEvent[] => journalFileRows(c, file, read);
    if (!file) return [];
    // The measurement's carrier switch (`leakNoJournalWalk`, src/assistant/leak-counts.ts):
    // the rows go straight from the file to the caller and nothing is kept. The run beside
    // one without the switch is what attributes retention to the walk above.
    if (leakNoJournalWalk()) return fileRows(() => readJournal(file));
    const size = fs.statSync(file).size;
    let byFile = journalWalked.get(c);
    if (!byFile) {
      journalWalked.set(c, (byFile = new Map()));
      if (leakCountsOn()) {
        journalWalkedSeen.add(new WeakRef(byFile));
        leakRegister('journalWalked', journalWalkedReading);
      }
    }
    const hit = byFile.get(file);
    if (hit?.size === size) return [...hit.rows];
    if (hit && size > hit.size) {
      appended(hit, fileRows(() => readJournalSince(file, hit.size)), size);
      return [...hit.rows];
    }
    const kept = walked(fileRows(() => readJournal(file)), size);
    byFile.set(file, kept);
    return [...kept.rows];
  } catch (e) { c.deps.pushLog(`[session] journal not read: ${(e as Error).message}`); return []; }
}

// A conversation's journal file read whole, for a caller the walk's tail did not answer:
// the rows go to the caller and are kept nowhere, so what stays in memory is the tail's.
// A row that is on disk is answered, however old — a receipt or a shed call's data past
// JOURNAL_WALK_TAIL reads here.
export function journalRowsWholeTo(c: Conversation, from: string): JournalEvent[] {
  try {
    const file = journalFileOf(c, from);
    if (!file) return [];
    return journalFileRows(c, file, () => readJournal(file));
  } catch (e) { c.deps.pushLog(`[session] journal not read: ${(e as Error).message}`); return []; }
}

// The journal file as it stands — its size and its last write — for a reader that derives
// a view of the rows and rebuilds only when the file moves. `null` where there is no file.
export function journalStampTo(c: Conversation, from: string): { size: number; mtimeMs: number } | null {
  let file: string | null = null;
  try {
    file = journalFileOf(c, from);
    if (!file) return null;
    const st = fs.statSync(file);
    return { size: st.size, mtimeMs: st.mtimeMs };
  } catch (e) { if (file && fs.existsSync(file)) c.deps.pushLog(`[session] journal not read: ${(e as Error).message}`); return null; }
}

// The journal file a conversation's own lines land in at `from`: a subagent's own file
// where it keeps one; else the file `journalTo` appends to (each id's home, a fork's old
// id redirected to the fork); else — a child whose lines route into a journal above —
// the file the routing conversation's own lines land in.
function journalFileOf(c: Conversation, from: string): string | null {
  if (c.subJournalId) {
    const at = rootJournal(c);
    return at ? subJournalPath(at.home, at.id, c.subJournalId) : null;
  }
  if (!c.journalRoute) {
    let id = from;
    for (let i = 0; i < 64 && c.forkedTo.has(id); i++) id = c.forkedTo.get(id)!;
    const home = id && c.deps.sessionsDir() ? homeOf(c, id) : null;
    return home ? journalPath(home, id) : null;
  }
  return c.parent ? journalFileOf(c.parent, c.parent.sessionId ?? '') : null;
}

// The closing line of a subagent stopped before it finished: what stopped it (`clear`,
// `exit` or `person`), once, with the text and the reasoning of the round it was in
// (the same `cut` and `reasoning` a turn's own `end` carries when it is cut off).
export function closeOwnFile(c: Conversation, by: string): void {
  journalToOwnFile(c, { t: 'end', stopped: by, ...(c.roundText ? { cut: c.roundText } : {}), ...(c.roundReasoning ? { reasoning: capReasoning(c.roundReasoning) } : {}) });
  c.subJournalStopped = true;
}

// `person` — the event is something the person said or ran (or the question a turn
// starts from): the session gets its id if it has none.
export function journal(c: Conversation, ev: JournalEvent, opts: { person?: boolean } = {}): string {
  if (c.journalRoute) { c.journalRoute(ev); return ''; }
  const dir = c.deps.sessionsDir();
  if (!dir) return '';
  const stamped = { ...ev, at: ev.at ?? new Date().toISOString() };
  if (!c.sessionId && !opts.person) { c.journalBuf.push(stamped); return ''; }
  const id = ensureSessionId(c);
  let fresh = false;
  try { fresh = !fs.existsSync(journalPath(homeOf(c, id) ?? dir, id)); } catch { /* an id that is not one — journalTo says so */ }
  if (fresh) {
    const imported = c.journalImport ?? [];
    journalTo(c, id, { t: 'start', id, ...(imported.length ? { continued: true } : {}) });
    for (const m of imported) { const row = rowOf(m, c.deps.viewRenderers()); if (row) journalTo(c, id, { ...row, imported: true }); }
  }
  c.journalImport = null;
  for (const held of c.journalBuf.splice(0)) journalTo(c, id, held);
  journalTo(c, id, stamped);
  return id;
}

// The host's LLM service as a tool is handed it — a plugin tool asking the model: the
// nested run's calls, their start, their y/n and their end, go into the journal of
// `from`'s session. (A background task is a conversation of its own and journals
// through its `journalRoute`, not through this.) Only a caller that passed a
// confirmation gets a y/n, journaled as its answer `by: 'plugin'`; with none, agentChat
// declines each write itself and the journal hears it as a declined call.
export function journaledChatLLM(c: Conversation, from: string) {
  return (messages: unknown[], opts: Record<string, any> = {}) => {
    const { confirmWrite: answer, ...rest } = opts;
    return c.deps.chatLLM(messages as ChatMessage[], {
      // A nested run's repeat of a failed request is a log line, unless the caller
      // answers it.
      onRetry: (info: RetryInfo) => retryWait(c, info, false),
      ...rest,
      // A nested run has no parent to ask and no child to answer.
      withholdTools: [...new Set([...NESTED_WITHHELD, ...((rest.withholdTools as readonly string[] | undefined) ?? [])])],
      onRound: (info: { index: number; usage?: TokenUsage }) => {
        const radius = c.usageRadius('plugin');
        // The row names the model the request RAN: a caller-supplied one on `rest`
        // (its own override), else the conversation's effective model.
        const model = typeof rest.model === 'string' && rest.model.trim() ? rest.model.trim() : c.effectiveModel() ?? null;
        if (radius) recordUsage(radius, new Date().toISOString(), model, info.usage);
        (rest.onRound as ((i: unknown) => void) | undefined)?.(info);
      },
      onToolStart: (call: { id?: string; name: string; args: Record<string, unknown>; confirm: boolean }) => {
        journalTo(c, from, callStartEvent(call));
        rest.onToolStart?.(call);
      },
      onToolRun: (run: ToolRun) => {
        journalTo(c, from, callEndEvent(run, c.deps.viewRenderers()));
        rest.onToolRun?.(run);
      },
      ...(typeof answer === 'function' ? {
        confirmWrite: confirmFor({ kind: 'caller', confirm: answer as ConfirmWrite }, { conv: c, journalId: from }),
      } : {}),
    } as never);
  };
}

// A row the host says to the person: drawn and journaled.
export function pushNote(c: Conversation, content: string): void {
  journal(c, { t: 'row', role: 'note', text: content });
  c.setRows((cur) => [...cur, { role: 'note', content }]);
}

// The fork note's text.
const forkNoteText = (title: string, id: string): string =>
  `Session "${title || id}" was changed elsewhere — saved this conversation as a new session.`;

// `silent` — nothing shown, no notify — for the paths that write on the way out (exit,
// unmount): the screen is not going to be read again, though the fork itself (never
// overwrite what changed) still happens even there. A closed conversation saves nothing:
// the chat saved it before it closed it.
export function writeSession(c: Conversation, opts: { silent?: boolean } = {}): void {
  if (c.closed) return;
  if (c.saveTimer) { clearTimeout(c.saveTimer); c.saveTimer = null; }
  const dir = c.deps.sessionsDir();
  if (!dir || !c.currentRows().some((m) => keepSpoke(m.role))) return; // nothing said or run yet
  try {
    // The first save stamps the session's name and its title; a screen reads both, so a
    // save that names the session tells it (no other write changes them).
    const named = c.sessionId;
    const titled = c.title;
    const snap = snapshotSession(c);
    const home = homeOf(c, snap.id) ?? projectHome(dir, snap.project ?? null);
    const disk = sessionFingerprint(home, snap.id);
    if (!sessionFingerprintsEqual(disk, c.fingerprint)) {
      // Someone else changed this file since we last read or wrote it — an older host
      // with no lock, a hand edit (rev alone would miss a hand edit that leaves the
      // number untouched, or two foreign writes that both have no `rev` field at all).
      // Never overwrite what we have not seen: fork this conversation into a new
      // session instead.
      const forkedId = newSessionId();
      const now = new Date().toISOString();
      releaseLockOf(c);
      // The fork is the same conversation: the same project, the same directory.
      c.homes.set(forkedId, home);
      acquireLock(home, forkedId, c.deps.lockToken);
      const forked: Session = { ...snap, id: forkedId, createdAt: now, updatedAt: now };
      const fp = saveSession(home, forked);
      c.sessionId = forkedId; c.createdAt = now; c.fingerprint = fp;
      // The fork's journal begins with where it came from; what came before is in that
      // session's journal.
      journalTo(c, forkedId, { t: 'start', id: forkedId, 'fork-of': snap.id });
      c.forkedTo.set(snap.id, forkedId);
      const text = forkNoteText(snap.title, snap.id);
      if (!opts.silent) {
        pushNote(c, text);
        c.deps.notify();
      }
      return;
    }
    c.fingerprint = saveSession(home, snap);
    if (!opts.silent && (c.sessionId !== named || c.title !== titled)) c.noticeStateChange();
  } catch (e) {
    c.deps.pushLog(`[session] not saved: ${(e as Error).message}`);
  }
}

// The save 250 ms after the last change: a burst of changes writes once, after the
// render that carries the change — the list is read as last drawn (`Conversation.rows`).
export function persist(c: Conversation): void {
  if (c.closed) return;
  if (c.saveTimer) clearTimeout(c.saveTimer);
  c.saveTimer = setTimeout(() => { c.saveTimer = null; writeSession(c); }, 250);
}

// The chat shows the session's end: an answer that came before now is seen, and the
// file says so at the next save.
export function markSeen(c: Conversation): void {
  if (!c.shows() || !c.answeredAt || c.seenAt >= c.answeredAt) return;
  c.seenAt = new Date().toISOString();
  persist(c);
}

// A client read the session's end — the picker's `done` moving to `idle` — though no chat
// shows the conversation. Only `seenAt` moves past `answeredAt`; the answer, its time and
// the transcript stay as they were. The file says so at the next save.
export function markRead(c: Conversation): void {
  if (!c.answeredAt || c.seenAt >= c.answeredAt) return;
  c.seenAt = new Date().toISOString();
  persist(c);
}

// The model half of opening a saved session — the chat does its own half after it.
// `fingerprint` is the caller's — taken with a stat BEFORE the content in `s` was read,
// never re-derived here. Reading it fresh off the disk at this point (after `s` was
// already loaded) would leave a window: a foreign write landing between the two reads
// would then be recorded as "seen" even though `s` never saw it, and the next save would
// silently overwrite it. Taking the fingerprint first means a write in that window is
// instead caught — the next save finds the disk has moved and forks. `dir` — the
// directory the session's file was found in. The conversation it opens into is a new
// one (`/resume`), or the chat's first, which has shown nothing yet (the start); every
// field below is set from the file whole, never left to what the object was made with.
export function applySession(c: Conversation, s: Session, fingerprint: SessionFingerprint, dir: string): void {
  c.sessionId = s.id; c.createdAt = s.createdAt;
  c.homes.set(s.id, dir);
  c.sessionProject = s.project ?? null;
  c.journalBuf = []; // nothing held: the session's journal begins where its file left off
  // The session writes its own journal: no redirect of its id to a fork.
  c.forkedTo.delete(s.id);
  let journaled = true;
  try { journaled = !c.deps.sessionsDir() || fs.existsSync(journalPath(dir, s.id)); } catch { /* not an id — nothing to journal */ }
  c.journalImport = journaled ? null : (s.messages as Record<string, unknown>[]).filter((m) => m.role !== 'system');
  c.title = s.title;
  c.answeredAt = s.answeredAt ?? ''; c.seenAt = s.seenAt ?? '';
  markSeen(c); // opened where the conversation shows: its end is on screen
  c.fingerprint = fingerprint;
  c.api = s.api as unknown as ChatMessage[];
  // A summary saved with tool-call markup in it is read without it: it rides in every
  // later system context.
  c.summary = stripToolMarkup(s.summary ?? '');
  c.plan.load(s.plan, s.promises);
  c.outcome = s.outcome;                 // how the session's work ended; absent — it has not said
  c.runSource = s.source;                // where a pipeline run came from; absent — an ordinary chat
  c.verdicts = s.verdicts ?? [];         // the delivered reviewer verdicts; absent in older sessions
  c.toolSet.load(s.tools);
  c.resetLiveViews(); // no live view tracked: the session's views are as saved
  c.resetImages(s.images ?? [], s.imageSeq ?? 0);
  c.recall = createRecallState(s.recall); // the ids are hashes: they still name the same items
  c.setAutoMode(s.autoMode ?? 'ask', false); // the mode the session was left in; the file already says it
  c.skillsList = s.skillsList ?? null; // the skills list the session froze at its first request; absent — taken fresh
  c.model = s.model ?? undefined; // the model the session ran; absent — ai.model
  c.effort = s.effort ?? undefined; // the thinking level it named; absent — the model's own
  c.scope = s.scope ?? null; // the lens the session was started under; absent — none
  // The saved scope's own lease on writes comes back with it; a session with no scope
  // keeps the policy its caller gave.
  if (s.scope) c.policy = scopePolicyOf(s.scope, (line) => c.deps.pushLog(line));
  c.roundTools = false; // no round is being written
  c.usage = s.usage;
  c.prompts = s.prompts.slice();
  if (c.drawnRows) c.drawnRows = s.messages as ChatMsg[];
  c.setRows(s.messages as ChatMsg[]);
  // The heavy window holds for a history read in as for one lived: the places its newest
  // turns begin at are seeded from the file's own messages (./heavy-window.ts
  // `historyTurnStarts`), so the next turn's end sheds from the same cut the live ring
  // had at the save — the newest HEAVY_KEEP_TURNS turns keep their data, not lose it all.
  c.apiStarts = historyTurnStarts(c.api);
  c.shedHeavy();
  // The drawn list a carried conversation holds is what its save writes until the chat
  // draws it: it takes the shed list too.
  if (c.drawnRows) c.drawnRows = c.messages;
  // After the list is replaced, so the note the directory brings lands in it (said once
  // — a session that ends in the same note is left as it is). No note waits for a turn's
  // end: none runs.
  c.projectNote = null;
  // A mode other than `ask` is said once at the opening: it is a standing permission
  // the person may not remember granting. Not repeated when the session ends in the
  // same note (a restart that changed nothing).
  if (c.autoMode !== 'ask') {
    const note = autoRestored(c.autoMode, shellAutoRun(c.deps.config() as { shell?: unknown }), c.autoHeldNow());
    if (c.currentRows().at(-1)?.content !== note) c.pushNote(note);
  }
  c.project = emptyProject();
  c.shell.setCwd(s.shellCwd ?? null);
  // The restored list REPLACES whatever this restore walked: the save's record is the
  // session's history, whole — a dir that has left the roots since re-records nothing new.
  c.shell.restoreRecents(s.recentCwd ?? []);
  // The sleeping children the session was saved with, rebuilt under it — after the shell's
  // directory is set, so each starts where the session was left.
  restoreChildren(c, s.children);
  // What the session's commands told the model is told again.
  c.shell.told.clear();
}
