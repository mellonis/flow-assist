// The conversation as an external watcher reads it (contract v1): one JSON value per
// session, a root row for the chat itself and one row per live descendant, so a menu-bar
// watcher can see which agents need the person. `buildStateFile` is pure — a caller holds
// the stamps map and the clock — and `startStateFiles` mirrors the snapshots of the live
// sessions into their session directory, writing a file only when it changed.
//
// Every string goes through `redactSecrets`: a title, a label, the tool a node runs and a
// command's line reach a file outside the host, and none of them may carry a token.
import fs from 'node:fs';
import path from 'node:path';
import type { Conversation } from './conversation.js';
import type { Outcome, TreeNode } from './conversation-types.js';
import { redactSecrets } from './secrets.js';

// The chat's own row: the conversation itself rather than a descendant of it.
const ROOT_KEY = 'root';
const ROOT_LABEL = 'you';

interface StateShell {
  command: string;
  lines: number;
  running: boolean;
  state: string;
}

export interface StateNode {
  // 'root' for the chat itself.
  key: string;
  label: string;
  // `kind` passes through from `TreeNode` — a child's own kind, or `shell` for a job —
  // beside `chat` for the chat's own row.
  kind: 'chat' | 'task' | 'subagent' | 'shell';
  status: 'waiting' | 'asks' | 'working' | 'queued' | 'delayed' | 'idle';
  depth: number;
  answered: boolean;
  latest: string;
  // ISO-8601: when this status began, kept across snapshots by `stateStamp`.
  at: string;
  // ms epoch, from `TreeNode.until`.
  until: number | null;
  shell: StateShell | null;
}

export interface StateFileV1 {
  version: 1;
  id: string;
  project: string | null;
  title: string;
  pid: number;
  // ISO-8601, the moment of the snapshot.
  writtenAt: string;
  // ISO-8601, the session's own last change.
  updatedAt: string;
  status: 'working' | 'waiting' | 'held' | 'done' | 'idle';
  // [0] is the chat itself, then `conv.tree()` order.
  tree: StateNode[];
  // How the session's work ended, declared by `set_outcome`: the session's own field in
  // the SAME shape the session file holds (conversation-types.ts, `Outcome`), never a
  // status value. Additive: `version` stays 1, and a reader that knows no outcome sees
  // the key absent, not null. Its two lines are redacted like every other string here.
  outcome?: Outcome;
}

// One `{status, at}` per node key: what each node's status was at the last snapshot and
// when it became that. The caller keeps it for the session's life, so a status a watcher
// reads is timed from its start and not from the last write.
export type StateStamps = Map<string, { status: StateNode['status']; at: number }>;

export interface StateFileInput {
  id: string;
  project: string | null;
  title: string;
  status: StateFileV1['status'];
  // ms epoch, the session's own last change.
  updatedAt: number;
  pid: number;
  // The chat itself: its status, what it runs now, and whether an answer waits unread.
  own: { status: StateNode['status']; latest: string; answered: boolean };
  nodes: TreeNode[];
  // The session's declaration, when it made one; absent — it has not said.
  outcome?: Outcome;
}

// The ISO time `key`'s status began: a status that differs from the last snapshot (or a
// key seen for the first time) is stamped with `now`, and one that did not change keeps
// the moment it began.
export function stateStamp(stamps: StateStamps, key: string, status: StateNode['status'], now: number): string {
  const prev = stamps.get(key);
  if (!prev || prev.status !== status) stamps.set(key, { status, at: now });
  return new Date(stamps.get(key)!.at).toISOString();
}

function shellOf(n: TreeNode): StateShell | null {
  if (!n.shell) return null;
  return {
    command: redactSecrets(n.shell.command),
    lines: n.shell.lines,
    running: n.shell.running,
    state: redactSecrets(n.shell.state),
  };
}

function nodeOf(n: TreeNode, stamps: StateStamps, now: number): StateNode {
  return {
    key: n.key,
    label: redactSecrets(n.label),
    kind: n.kind,
    status: n.status,
    depth: n.depth,
    answered: n.answered === true,
    latest: redactSecrets(n.latest),
    at: stateStamp(stamps, n.key, n.status, now),
    until: n.until ?? null,
    shell: shellOf(n),
  };
}

// The session's declaration as a watcher reads it: `Outcome`'s own shape with its two
// model-written lines redacted. An absent or empty value is left out whole — the rule
// `outcomeInput` holds a declaration to (outcome.ts) — so a snapshot without one carries
// no key at all. The field-by-field rebuild is what makes redaction total: a `{...o}`
// spread would leak a future string field, at the cost of dropping a future optional
// field this rebuild does not name.
function outcomeOf(o: Outcome | undefined): Outcome | undefined {
  if (!o) return undefined;
  return {
    status: o.status,
    ...(o.artifact ? { artifact: redactSecrets(o.artifact) } : {}),
    ...(o.summary ? { summary: redactSecrets(o.summary) } : {}),
    at: o.at,
  };
}

// The snapshot a watcher reads for one conversation at `now`.
export function buildStateFile(input: StateFileInput, stamps: StateStamps, now: number): StateFileV1 {
  const root: StateNode = {
    key: ROOT_KEY,
    label: ROOT_LABEL,
    kind: 'chat',
    status: input.own.status,
    depth: 0,
    answered: input.own.answered === true,
    latest: redactSecrets(input.own.latest),
    at: stateStamp(stamps, ROOT_KEY, input.own.status, now),
    until: null,
    shell: null,
  };
  const outcome = outcomeOf(input.outcome);
  return {
    version: 1,
    id: input.id,
    project: input.project === null ? null : redactSecrets(input.project),
    title: redactSecrets(input.title),
    pid: input.pid,
    writtenAt: new Date(now).toISOString(),
    updatedAt: new Date(input.updatedAt).toISOString(),
    status: input.status,
    tree: [root, ...input.nodes.map((n) => nodeOf(n, stamps, now))],
    ...(outcome ? { outcome } : {}),
  };
}

// ---- the writer: each live session's snapshot, mirrored beside its session file ----

// The snapshot input of a live conversation: a root row for the chat itself and the tree
// below it. `status` is the registry's own word for the session — the picker's
// `SessionStatus`, where a wait counts only when the person must answer it — `forPid` this
// process, and `now` both the moment of the snapshot and the session's own last change: a
// file is written only when its content changed, so a write IS the change.
//
// `own.answered` is the session's `done` — an answer nobody has read, as the picker and the
// registry read it. Not `unseenAnswer` itself: that lives in `sessions.ts`, which imports
// this module, and a runtime import back would be a cycle; `Conversation.status` applies
// exactly that predicate behind its wait and busy clauses, and those are the two cases in
// which an older answer is no longer what the person is owed.
//
// `outcome` is the conversation's own declaration, when it made one: the same field the
// session file holds, so the mirror says what a restart would restore.
export function stateInputOf(conv: Conversation, status: StateFileV1['status'], forPid: number, now: number): StateFileInput {
  return {
    id: conv.sessionId,
    project: conv.currentProject(),
    title: conv.title,
    status,
    updatedAt: now,
    pid: forPid,
    own: { status: ownStatus(conv), latest: ownLatest(conv), answered: conv.status === 'done' },
    nodes: conv.tree(),
    ...(conv.outcome ? { outcome: conv.outcome } : {}),
  };
}

// What the chat itself is doing, from the person's side: a y/n or a question waits for
// them, an `ask_parent` waits for the model, and otherwise it works or it rests.
const ownStatus = (c: Conversation): StateNode['status'] =>
  c.confirm || c.question ? 'waiting' : c.parentAsk ? 'asks' : c.status === 'working' ? 'working' : 'idle';

// What it waits on, in one line: the tool a y/n names, else the question on screen.
const ownLatest = (c: Conversation): string =>
  c.confirm ? `${c.confirm.name} — y/n` : c.question?.state.questions[c.question.state.index]?.question ?? '';

// What `stateSources` reads a host's live conversations through: the chat's own registry
// (registry.ts) or a test rig's, whichever holds them.
export interface StateSource {
  live(): readonly Conversation[];
  statusOf(id: string): StateFileV1['status'] | null;
}

// The writer's `sources`: the live sessions alone — a task or a subagent is a node of its
// session's tree, never a session — each read by `stateInputOf`. One conversation is read
// inside its own try: a snapshot that cannot be built says nothing about the others and
// must not stop them, and a conversation skipped here is simply absent from the list, which
// the writer reads as one that left and takes away the file it wrote for it.
export function stateSources(convs: StateSource, pid: number, now: () => number = Date.now): () => StateFileInput[] {
  return () => {
    const inputs: StateFileInput[] = [];
    for (const c of convs.live()) {
      try {
        if (c.kind !== 'session' || c.closed || c.sessionId === '') continue;
        inputs.push(stateInputOf(c, convs.statusOf(c.sessionId) ?? 'idle', pid, now()));
      } catch {
        // A conversation whose snapshot cannot be built leaves no mirror behind: see above.
      }
    }
    return inputs;
  };
}

const STATE_SUFFIX = '.state.json';

// The file one session's snapshot lives in, beside its `<id>.json`.
const statePath = (dir: string, id: string): string => path.join(dir, `${id}${STATE_SUFFIX}`);

// What a watcher reads as "this session changed": the whole snapshot but the two moments
// that move with the clock — the tick's own reading and the session's last change, which is
// that same reading. Everything else changing is a change.
const detectionString = (snapshot: StateFileV1): string => JSON.stringify({ ...snapshot, writtenAt: '', updatedAt: '' });

// Best-effort: a state file is a mirror, and a session taken away leaves nothing to
// mirror. A failed unlink is not the host's to report.
export function removeStateFile(dir: string, id: string): void {
  try {
    fs.unlinkSync(statePath(dir, id));
  } catch {
    // Not there, or not ours to remove.
  }
}

// Carries a session's mirror into the directory the session itself moved to (sessions.ts,
// `moveSessionToProject`). A file a crashed run left behind — or one written in the second
// before its session was put away — would otherwise stay where the session no longer is,
// invisible to a watcher and keeping that directory from being pruned. A destination that
// already holds a mirror keeps it and the source copy goes: both read the same session, and
// the writer rewrites the one that stays. Best-effort, like the remove above.
export function moveStateFile(from: string, to: string, id: string): void {
  const src = statePath(from, id);
  try {
    if (!fs.existsSync(src)) return;
    const dest = statePath(to, id);
    if (fs.existsSync(dest)) fs.unlinkSync(src);
    else fs.renameSync(src, dest);
  } catch {
    // A mirror that could not follow never stays behind as a stale one.
    removeStateFile(from, id);
  }
}

// Mirrors every live session's snapshot into `dir` once a tick, writing a session's file
// only when its snapshot changed and removing the file of one that left `sources()`.
// A mirror never breaks the host: a write that fails is swallowed, and the next tick
// tries again. `dir: null` — sessions kept in memory — writes nothing at all.
//
// `dirOf` places one session's file: sessions live under a mirror of their project's path,
// so a session's file belongs beside its `<id>.json`, in the directory the sessions' own
// functions are given when they take it away. `dir` alone when none is said.
export function startStateFiles(opts: {
  dir: string | null;
  sources: () => StateFileInput[];
  dirOf?: (input: StateFileInput) => string | null;
  intervalMs?: number;
  now?: () => number;
}): { stop(): void; flushNow(): void } {
  const { dir, sources, dirOf } = opts;
  const now = opts.now ?? Date.now;
  // Per session: the time each node's status began, and the directory and change-detection
  // string of the snapshot last written. Both live as long as the writer, so a status is
  // timed from its start across ticks, a snapshot that did not change costs no write, and a
  // session that drops out and comes back keeps the times its statuses began.
  const stamps = new Map<string, StateStamps>();
  const last = new Map<string, { dir: string; detect: string }>();

  // A temp file in the same directory, then a rename over the target: a reader never
  // sees half a snapshot, and a temp left by a crash carries this process's pid. The
  // directory is made when it is not there yet — a session that has nothing saved beside
  // it has no project mirror either.
  const write = (base: string, id: string, text: string): void => {
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    const target = statePath(base, id);
    const tmp = `${target}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${text}\n`, { mode: 0o600 });
    fs.renameSync(tmp, target);
  };

  const tick = (): void => {
    if (!dir) return;
    const seen = new Set<string>();
    for (const input of sources()) {
      seen.add(input.id);
      try {
        const base = dirOf ? dirOf(input) : dir;
        const was = last.get(input.id);
        // A session with no directory has no file to keep: one written before goes.
        if (!base) {
          if (was) {
            removeStateFile(was.dir, input.id);
            last.delete(input.id);
          }
          continue;
        }
        const forSession = stamps.get(input.id) ?? new Map<string, { status: StateNode['status']; at: number }>();
        stamps.set(input.id, forSession);
        const snapshot = buildStateFile(input, forSession, now());
        const detect = detectionString(snapshot);
        // Unchanged content in the same directory costs no write. A session the picker moved
        // to another project has a new directory, so its file follows it there and the one
        // it left goes, however little the snapshot itself says.
        if (was && was.dir === base && was.detect === detect) continue;
        if (was && was.dir !== base) removeStateFile(was.dir, input.id);
        write(base, input.id, JSON.stringify(snapshot));
        last.set(input.id, { dir: base, detect });
      } catch {
        // One session's file failing — a full disk, a directory gone — says nothing
        // about the others, and must not stop them.
      }
    }
    for (const [id, written] of [...last]) {
      if (seen.has(id)) continue;
      removeStateFile(written.dir, id);
      last.delete(id);
    }
  };

  // One tick, synchronous: a test drives the writer without waiting for the interval.
  const flushNow = (): void => {
    try {
      tick();
    } catch {
      // A mirror is never the host's record: nothing here reaches a redraw or a turn.
    }
  };

  // A brain kept in memory has no file to write: it starts no timer, so nothing ticks over
  // a writer whose whole body is an early return.
  const timer = dir ? setInterval(flushNow, opts.intervalMs ?? 1000) : null;
  (timer as unknown as { unref?: () => void } | null)?.unref?.();

  return { stop: () => { if (timer) clearInterval(timer); }, flushNow };
}
