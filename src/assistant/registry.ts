// Every conversation a host runs is made here, by one of these (sessions-journal-spec.md, "A host makes
// its conversations through one registry"): the chat has one for its life, the one-shot
// one for its run, a test rig one per rig. It holds what is the host's rather than any
// one conversation's: the lock token that makes a session's lock this host's own, what is
// said once for all of them, the conversation the chat draws, and the one exit hook.
import { Conversation } from './conversation.js';
import { askClock } from './child-ask-guard.js';
import type { ConfirmPolicy } from './confirm-policy.js';
import { NO_FILE, journalTo, pushNote, snapshotSession } from './conversation-session.js';
import { wholeOrDefault } from './rounds.js';
import type { CloseReason, ConversationDeps, ConversationKind, ConversationStatus, ChatMsg, PeerSeat } from './conversation-types.js';
import type { ChatMessage } from './agent.js';
import { hostDeps, type DepsSource } from './host-deps.js';
import path from 'node:path';
import { hostStateDir } from '../config/load.js';
import { ShellJobs } from './shell-job.js';
import { acquireLock, bySomeone, flushOnExit, loadSession, makeLockToken, newSessionId, projectHome, saveSession, searchText, sessionFingerprint, sessionRows, sessionTitle, type Session, type SessionFingerprint, type SessionRow } from './sessions.js';

// What a registry change is about: the conversations and the list (`state`), or only the
// unread bookkeeping (`attention`), which moves no drawn screen.
export type ChangeReason = 'state' | 'attention';

// The one clause table a live conversation's picker status is read from: waiting wins (its
// own y/n or question, or one below it), then working while a child works, else its own
// status. `statusOf` reads a session the registry holds and the wire's read side reads a
// conversation it knows by name, so both ask here and cannot drift.
export const liveStatus = (own: ConversationStatus, subtreeWaiting: boolean, hasWorkingChildren: boolean): ConversationStatus =>
  own === 'waiting' || subtreeWaiting ? 'waiting' : hasWorkingChildren ? 'working' : own;

// The host's bookkeeping for background tasks, shared by every conversation it makes
// (sessions-journal-spec.md, "A host makes its conversations through one registry").
export interface ChildSlots {
  // A task counted from the moment it is armed (its delay starts): what `N in background`
  // shows. `timer` is the delay's handle, kept so `cancelArmed` can stop a task that has
  // not started.
  arm(timer?: ReturnType<typeof setTimeout>): void;
  // An armed task that starts, ends, or never starts.
  disarm(timer?: ReturnType<typeof setTimeout>): void;
  // Clears every armed task that has not started yet: its timer and its count.
  cancelArmed(): void;
  // Runs `run` now when a slot is free, else queues it (FIFO); the slot frees when `run`
  // settles. Returns what takes it out of the queue again: true when it was still queued
  // (then `run` never runs), false when it had started.
  admit(run: () => Promise<void>): () => boolean;
  // Armed + queued + running, the waiting ones among the running.
  backgroundCount(): number;
  // Running and not waiting for the person: what is held against the limit.
  running(): number;
  // Running children that wait for the person's answer. They are counted by
  // `backgroundCount` and hold no slot.
  waitingCount(): number;
  // A running child began to wait (+1) or its wait ended (-1). A begun wait frees its slot
  // at once, so the queue admits what it can; an ended one takes the slot back without
  // asking, so the count may stand over the limit until jobs end.
  markWaiting(delta: 1 | -1): void;
}

export interface RegistryInit extends Omit<DepsSource, 'lockToken' | 'current'> {
  // One exit hook for the registry (`closeAll('exit')`): whatever happens at exit, every
  // live conversation's last change is written and its lock released, in that order, each
  // task still counted says in its session's journal that it stopped, and all of them
  // close.
  exitHook?: boolean;
  // Where the running background shells are listed for the next start (a courtesy for
  // finding what a crash left); null — nowhere. Absent: `shell-jobs.json` in the host's
  // state directory.
  jobsFile?: string | null;
}

// The branch note's text: a branch opens on where it came from (a fork is never silent).
const branchNoteText = (title: string): string => `Forked from "${title}"`;
// What the person is told when a fork branches the conversation.
const FORK_TOAST = 'Forked — /sessions lists both.';

export class ConversationRegistry {
  // One for the host's whole life: what makes a lock this host's own (sessions.ts,
  // "Ownership lock").
  readonly lockToken = makeLockToken();
  readonly canAsk: boolean;
  private readonly said = { memoryMissing: false, configAsking: new Map<string, Conversation>() };
  private readonly convs = new Set<Conversation>();
  private onScreen: Conversation | null = null;
  // Tasks run at most `max(1, sessions.maxRunning - 1)` at a time (default 4, so three): a
  // session's own turn keeps the slot the count leaves it and never waits on a task.
  readonly children: ChildSlots = this.makeSlots();
  // The background shells of every conversation of this host: one counter, one limit.
  readonly jobs: ShellJobs;
  private unhookExit: (() => void) | null = null;

  constructor(private readonly init: RegistryInit) {
    this.canAsk = init.canAsk;
    this.jobs = new ShellJobs({
      config: () => init.config() as { shell?: unknown },
      stateFile: () => (init.jobsFile === undefined ? path.join(hostStateDir(), 'shell-jobs.json') : init.jobsFile),
    });
    if (init.exitHook) this.unhookExit = flushOnExit(() => this.closeAll('exit'));
  }

  private makeSlots(): ChildSlots {
    let armed = 0;
    // Started runs, the ones waiting for the person included; `held` is what the limit
    // counts.
    let running = 0;
    let waiting = 0;
    const held = (): number => running - waiting;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const queue: Array<() => Promise<void>> = [];
    const limit = (): number => {
      const sessions = this.init.config().sessions as { maxRunning?: unknown } | undefined;
      return Math.max(1, wholeOrDefault(sessions?.maxRunning, 4, 2) - 1);
    };
    const admitQueued = (): void => {
      while (queue.length && held() < limit()) start(queue.shift()!);
    };
    const start = (run: () => Promise<void>): void => {
      running++;
      const done = (): void => { running--; admitQueued(); };
      let p: Promise<void>;
      try { p = run(); } catch (e) { p = Promise.reject(e); }
      p.then(done, done);
    };
    return {
      arm: (timer) => { armed++; if (timer !== undefined) timers.add(timer); },
      disarm: (timer) => { armed = Math.max(0, armed - 1); if (timer !== undefined) timers.delete(timer); },
      cancelArmed: () => {
        for (const t of timers) clearTimeout(t);
        armed = Math.max(0, armed - timers.size);
        timers.clear();
      },
      admit: (run) => {
        if (held() < limit()) { start(run); return () => false; }
        queue.push(run);
        return () => {
          const at = queue.indexOf(run);
          if (at < 0) return false;
          queue.splice(at, 1);
          return true;
        };
      },
      backgroundCount: () => armed + queue.length + running,
      running: held,
      waitingCount: () => waiting,
      markWaiting: (delta) => {
        waiting = Math.min(running, Math.max(0, waiting + delta));
        if (delta > 0) admitQueued();
      },
    };
  }

  // What a conversation of this host is handed; `current` is the one the chat draws.
  deps(): ConversationDeps {
    const { exitHook: _exitHook, jobsFile: _jobsFile, ...src } = this.init;
    return { ...hostDeps({ ...src, lockToken: this.lockToken, current: () => this.onScreen }), said: this.said, children: this.children, jobs: this.jobs, forkOf: (prev, parts) => this.forkOf(prev, parts), peers: (self) => this.peers(self) };
  }

  private track(c: Conversation): Conversation {
    this.convs.add(c);
    c.on('closed', () => {
      this.convs.delete(c);
      if (this.onScreen === c) this.onScreen = null;
      this.waitingSaid.delete(c);
    });
    // What a session nobody draws needs an answer to, said once (`movedToWaiting`).
    c.on('confirm', (ev) => { if (ev.request) this.movedToWaiting(c, ev.host ? 'a settings y/n' : 'a y/n'); else this.leftWaiting(c); });
    // A y/n of a child below it, parked or answered; the label is the owner's, read from
    // what the session offers.
    c.on('asking', () => {
      const what = this.belowSaid(c);
      if (c.subtreeWaiting && what) this.movedToWaiting(c, what);
      else this.leftWaiting(c);
    });
    c.on('question', (ev) => { if (ev.state && ev.parked) this.movedToWaiting(c, 'a question'); else if (!ev.state) this.leftWaiting(c); });
    // A left session's turn ending moves its status without a render of the chat's own
    // (the chat hears only the session it shows); whether it is put away is the watch's.
    c.on('turn-end', () => { if (c.headless) this.notifyChange(); });
    // A conversation joining is read-side news (a client's list, the picker): the change
    // listeners hear it, without the host's redraw — `create`/`fresh`/`restore` are called
    // by a screen that is already moving, sometimes from its render. Deferred so a listener
    // that re-renders lands after that render.
    queueMicrotask(() => {
      for (const fn of [...this.changeListeners]) {
        try { fn('state'); } catch { /* a listener is never fatal */ }
      }
    });
    return c;
  }
  // What waits below a session, as a toast says it: the oldest y/n or question to a parent
  // that waits for the person, named by the child that owns it. null with neither: a
  // question routed to a model is not for the person.
  private belowSaid(c: Conversation): string | null {
    const o = c.offered();
    if (!o) return null;
    return o.kind === 'ask' ? `a question from «${o.owner.label}»` : `a y/n from ${o.path[o.path.length - 1] ?? 'a subagent'}`;
  }
  // How a toast names a session.
  private nameOf(c: Conversation): string { return c.title ? `«${c.title}»` : 'an untitled session'; }
  // The sessions whose move to waiting is already said, until they leave waiting.
  private readonly waitingSaid = new Set<Conversation>();
  // A session the chat has left (`headless`) that now needs an answer: a toast and an
  // alert name it, once until it leaves waiting, and the picker re-reads. A conversation
  // with no view that was never shown is not "left" and says nothing.
  private movedToWaiting(c: Conversation, what: string): void {
    if (!c.headless || c.kind !== 'session' || this.waitingSaid.has(c)) return;
    this.waitingSaid.add(c);
    const svc = this.init.services() as { showMessage?: (t: string) => void; alert?: (title: string, body?: string) => void };
    const text = `${this.nameOf(c)} waits for your answer — ${what}`;
    try { svc.showMessage?.(`⏸ ${text}`); } catch { /* a toast is never fatal */ }
    try { svc.alert?.('flow-assist', text); } catch { /* an alert is never fatal */ }
    this.notifyChange();
  }
  // Nothing waits any more: the next move to waiting is said again. The picker re-reads
  // only when something was said, so an on-screen y/n's answer does not touch it.
  private leftWaiting(c: Conversation): void {
    if (c.confirm || c.question || c.subtreeWaiting) return;
    if (this.waitingSaid.delete(c)) this.notifyChange();
  }

  // A conversation that replaces another in the chat, with what it carries over.
  create(carry: ConstructorParameters<typeof Conversation>[1] = {}): Conversation {
    return this.track(new Conversation(this.deps(), carry));
  }
  // A new conversation as a driver starts one (`Conversation.fresh`).
  fresh(init: { kind: ConversationKind; policy: ConfirmPolicy }): Conversation {
    return this.track(Conversation.fresh(this.deps(), init));
  }
  // A saved session, opened into a conversation of its own (`Conversation.restore`). The
  // caller took the fingerprint before it read the session, and holds its lock.
  restore(session: Session, fingerprint: SessionFingerprint, dir: string, init?: { policy: ConfirmPolicy }): Conversation {
    const c = Conversation.restore(this.deps(), session, fingerprint, dir, init);
    this.forget(c.sessionId);
    return this.track(c);
  }

  // A fork (`/fork`, a `/btw` fork): the copy `parts` carries becomes a session of its
  // own beside the session it branches from — the same project, the same directory
  // (`writeSession`'s own fork is the precedent). The branch says where it came from:
  // its journal opens `fork-of` on the session it left, its chat carries one note, and
  // the person is told once, in the original. `prev` is touched by none of it — a turn
  // in flight goes on where it ran, and the branch starts from what is complete.
  forkOf(prev: Conversation, parts: { title: string; messages: ChatMsg[]; api: ChatMessage[] }): Conversation {
    const snap = snapshotSession(prev);
    const id = newSessionId();
    const now = new Date().toISOString();
    const branch: Session = {
      ...snap,
      id, createdAt: now, updatedAt: now,
      closed: false,
      title: parts.title,
      messages: parts.messages as unknown as Record<string, unknown>[],
      api: parts.api as unknown as Record<string, unknown>[],
      // The branch carries the conversation's words; the sleeping children stay with the
      // session they started in — their saved ids claim the record where it lies, and a
      // branch's id would orphan it.
      children: undefined,
      // A branch's work has not declared anything: the parent's terminal state is not
      // the branch's. The branch's own work declares its own outcome (the save-fingerprint
      // fork is different: it is the same conversation, and keeps the latest declaration).
      outcome: undefined,
    };
    const dir = this.init.sessionsDir();
    const home = dir ? prev.homes.get(snap.id) ?? projectHome(dir, snap.project ?? null) : null;
    if (home) acquireLock(home, id, this.lockToken); // a fresh id — nothing else could hold it
    const fingerprint = home ? saveSession(home, branch) : NO_FILE;
    const c = this.restore(branch, fingerprint, home ?? '', { policy: prev.policy });
    // The copy's journal begins with where it came from; what came before is in that
    // session's journal, so the rows the branch carries are never imported into this one.
    c.journalImport = null;
    journalTo(c, id, { t: 'start', id, 'fork-of': snap.id });
    pushNote(c, branchNoteText(snap.title));
    // News the parent held for its turn's end is the conversation's state: the branch
    // shows the same note as a row, as a fresh one with the carry would.
    for (const line of prev.laterNotes) c.pluginNote(line);
    const svc = this.init.services() as { showMessage?: (t: string) => void };
    try { svc.showMessage?.(FORK_TOAST); } catch { /* a toast is never fatal */ }
    return c;
  }

  live(): readonly Conversation[] { return [...this.convs]; }

  // Where this host's sessions live; null — kept in memory. The brain's session list
  // reads disk under it with this registry's own lock token, so a live session's lock
  // reads as the brain's own, never another process's.
  sessionRoot(): string | null { return this.init.sessionsDir(); }

  // ── a session the chat leaves while it has work of its own
  // The open conversation holding session `id`, if one is live here.
  bySession(id: string): Conversation | undefined {
    for (const c of this.convs) if (!c.closed && c.sessionId === id) return c;
    return undefined;
  }
  // How a live session reads to the picker. One held here with nobody drawing it may be
  // running its own turn or waiting for an answer, and its own status says so; with
  // neither it reads `working` while a child of it is at work, whatever its last answer or
  // result; a session held only for its idle subagents reads by its own status (`done`
  // while its answer is unread, else `idle`). Kept here, not in
  // `Conversation.status`, which others read as "a turn runs". null when no
  // conversation here holds it.
  statusOf(id: string): ConversationStatus | null {
    const c = this.bySession(id);
    if (!c) return null;
    return liveStatus(c.status, c.subtreeWaiting, c.hasWorkingChildren);
  }
  // The sessions one conversation addresses by name (`peer`): the picker's rows — the
  // brain's `sessions()` (src/server/local.ts) lists the same ones, beside the archived
  // rows it flags and no peer names — for this conversation's own project, ITSELF
  // included (its name is what the self refusal answers), each with the way a message
  // reaches it: the live conversation holding it here, else read in as one of this host's
  // own.
  peers(self: Conversation): PeerSeat[] {
    const root = this.init.sessionsDir();
    if (!root) return [];
    const rows = sessionRows(root, this.lockToken);
    const at = new Map(rows.map((r, i) => [r.id, i] as const));
    for (const c of this.live()) {
      const id = c.sessionId;
      if (c.closed || !id) continue;
      const status = this.statusOf(id) ?? 'idle';
      const i = at.get(id);
      if (i !== undefined) {
        rows[i] = { ...rows[i]!, status, lock: 'ours' };
        continue;
      }
      // A conversation whose file is not written yet is listed too — the host knows it
      // before disk does; the fields no name reads stay empty. Its `updatedAt` is stamped
      // from the clock seam (`askClock`), as the save stamps a written one.
      const messages = (c.getSnapshot().messages as unknown[]).filter((m): m is Record<string, unknown> => !!m && typeof m === 'object');
      rows.push({
        id, title: c.title || sessionTitle(messages), updatedAt: new Date(askClock.now()).toISOString(),
        turns: messages.filter(bySomeone).length, bytes: 0, lock: 'ours', status,
        ...(c.runSource ? { source: c.runSource } : {}),
        text: searchText(messages), dir: c.homes.get(id) ?? root, project: c.sessionProject ?? null,
      });
    }
    // Newest first, as the picker lists them. An archived session is out of sight: no
    // peer names it, and nothing addresses it as one of the project's other sessions.
    rows.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
    const project = self.currentProject() ?? null;
    return rows.filter((r) => !r.archived && (r.project ?? null) === project).map((row) => ({ row, open: () => this.bySession(row.id) ?? this.readIn(row) }));
  }
  // The conversation a message to `row` goes to when none is live here: the session read
  // in as one of this host's own — the picker's open, the same handshake (the fingerprint
  // before the file, then the lock). null when the file is gone by then or another
  // process holds the lock.
  private readIn(row: SessionRow): Conversation | null {
    // An ended row (left with `/clear`) is never restored: the object the person ended
    // takes nothing and is not resurrected here — the caller answers in words instead.
    if (row.closed) return null;
    const fingerprint = sessionFingerprint(row.dir, row.id);
    const session = loadSession(row.dir, row.id);
    if (!session) return null;
    if (acquireLock(row.dir, row.id, this.lockToken).status === 'held') return null;
    return this.restore(session, fingerprint, row.dir);
  }
  // A client read a live session's end: the picker's `done` moves to `idle`, and the read
  // side is told. The answer, its time and the transcript are untouched — only `seenAt`
  // moves past `answeredAt`. A session this process does not hold is refused by name; the
  // daemon answers for the sessions it runs. Read is also how a session stops being owed:
  // the attention bookkeeping forgets it (`forget`), for this read and the list's.
  markRead(id: string): { ok: true } | { ok: 'refused'; error: string } {
    const c = this.bySession(id);
    if (!c) return { ok: 'refused', error: `markRead: no live session ${id}` };
    c.markRead();
    this.forget(id);
    this.notifyChange();
    return { ok: true };
  }
  // Nothing of its own is left (sessions-journal-spec.md (a host makes its conversations through one
  // registry)), clause by clause:
  // - `busy`: a turn, a `!command`, a `!!` ask's hop or a slash command runs;
  // - `hasWorkingChildren`: something of the conversation's runs below it — a child
  //   whose subtree holds a turn or a background shell, or its own background shell
  //   still going. A SLEEPING child blocks nothing however it sleeps (with a queue, with
  //   an answer no one read): it is saved with its session (../conversation-session.ts)
  //   and the next open brings it back, so routine sleep never holds a lock forever;
  // - `confirm`, `question`: a y/n or a question waits for the person;
  // - `queue`: a message waits for the turn's end. The drain shifts the queue and the turn
  //   it starts sets `busy` in the same synchronous step, so `queue.length || busy` covers
  //   that hop;
  // - `configAsk`: the settings-file ask is in flight. It clears a microtask after its
  //   y/n's answer, and its loop may park the next change before that;
  // - `inboxWantsTurn`: the inbox would start a turn now, which the end of a turn does a
  //   macrotask after it ends. Parking lands the inbox as rows and closes the session, so
  //   a landing that still starts a turn keeps it loaded until that turn runs.
  quiescent(c: Conversation): boolean {
    return !c.busy && !c.hasWorkingChildren && !c.confirm && !c.question && c.queue.length === 0 && !c.configAsk && !c.inboxWantsTurn();
  }
  // What parks each conversation kept headless once it is quiescent: one "off" per
  // conversation, dropping every listener of its watch.
  private readonly watches = new Map<Conversation, () => void>();
  // The chat leaves `c` (a switch, `/new`). Quiescent, it is parked now; otherwise it
  // stays loaded, locked and headless — its turn going on, its y/n waiting, its tasks
  // running — and is parked once it is quiescent. Whatever may have ended its work asks
  // for one check, and every check is deferred a macrotask and reads the predicate
  // again: never from inside an `emit` (a park closes the object and clears the handlers
  // the emit is still walking, and `turn-end` comes before what the turn's end starts),
  // and only after what settles a microtask later (the settings ask).
  retire(c: Conversation): 'parked' | 'kept' {
    // Left, parked or kept: a screen its work deferred opens over no other session.
    c.deps.screens()?.dropFor?.(c);
    if (this.quiescent(c)) { this.park(c); return 'parked'; }
    c.headless = true;
    // Left while it already waits: the answer it needs is said now.
    if (c.confirm || c.question) this.movedToWaiting(c, c.question ? 'a question' : c.confirm?.name === 'config' ? 'a settings y/n' : 'a y/n');
    else if (c.subtreeWaiting) {
      const what = this.belowSaid(c);
      if (what) this.movedToWaiting(c, what);
    }
    this.watches.get(c)?.();
    this.watches.delete(c);
    let pending = false;
    const check = (): void => {
      if (pending) return;
      pending = true;
      setTimeout(() => {
        pending = false;
        if (c.closed || !this.watches.has(c)) return;
        if (!this.quiescent(c)) { this.keptSaid(c); return; }
        // A park that throws (a failed save or release) leaves the session loaded, locked
        // and shown `here`, and the log says why. The watch stays, but nothing of the
        // session's own is left to ask for another check: it stays so until the person
        // opens it and leaves it again, or until the exit.
        try { this.park(c); } catch (e) {
          const svc = this.init.services() as { pushLog?: (line: string) => void };
          try { svc.pushLog?.(`registry.park: ${c.sessionId}: ${e instanceof Error ? e.message : String(e)}`); } catch { /* a log line is never fatal */ }
          return;
        }
        this.watches.get(c)?.();
        this.watches.delete(c);
      }, 0);
    };
    const offs = [
      c.on('children', check),
      c.on('turn-end', check),
      c.on('confirm', (ev) => { if (!ev.request) check(); }),
      c.on('question', (ev) => { if (!ev.state) check(); }),
    ];
    this.watches.set(c, () => { for (const off of offs) off(); });
    this.notifyChange();
    return 'kept';
  }
  // The chat takes a headless conversation back: its watch is dropped, so coming to rest
  // parks nothing (a check already deferred finds no watch), and what it waits for is
  // said again if it is left again.
  reclaim(c: Conversation): void {
    this.watches.get(c)?.();
    this.watches.delete(c);
    this.keptUnread.delete(c);
    this.answerSaid.delete(c);
    c.headless = false;
    c.resetLeftWakes();
    this.waitingSaid.delete(c);
  }
  // A conversation the chat has left, put away: what waits in its inbox lands as rows, it
  // is saved, and only then is its lock released and the object closed — a result that
  // landed in it is in its file before another process may take the session. Only a
  // quiescent one: work going on in a closed conversation would write into an object
  // that saves nothing, so a park asked too early throws instead, and a trigger the
  // watch missed shows as a session never put away.
  park(c: Conversation): void {
    if (c.closed) return;
    if (!this.quiescent(c)) throw new Error('registry.park: the conversation still has work of its own');
    // Read before the park changes anything. A session parked from `retire` at rest is not yet
    // headless, and nothing finished while the person was away from it.
    const left = c.headless && c.kind === 'session';
    // Lands what waits. Nothing holds the inbox here: the conversation is quiescent, so
    // no turn of its own runs or is about to.
    c.takeInbox('rows');
    // Read after the inbox landed: what it brought is unseen by a conversation nobody shows.
    const unread = c.status === 'done';
    // A kept session already said so when its answer landed.
    const said = this.keptUnread.delete(c);
    c.save({ silent: true });
    c.releaseLock();
    c.close('park');
    // Only a park that went through remembers it; one that threw leaves the session live.
    if (unread && c.sessionId) {
      this.unseen.add(c.sessionId);
      // A task's result that landed is already named by its own toast, which says where.
      if (left && !said && c.messages.findLast((m) => m.role === 'assistant' || m.role === 'bg')?.role === 'assistant') this.finishedSaid(c);
    }
    this.notifyChange();
  }
  // A session left that has finished: its answer is waiting unread, a toast says so once
  // (a toast only, no alert; sessions-journal-spec.md (a host makes its conversations through one
  // registry)).
  private finishedSaid(c: Conversation): void {
    const svc = this.init.services() as { showMessage?: (t: string) => void };
    try { svc.showMessage?.(`● ${this.nameOf(c)} finished — its answer is unread`); } catch { /* a toast is never fatal */ }
  }
  // A session the chat left that stays loaded for work of its own (a subagent resting in
  // it, a task running) says what landed in it while nobody looked, as a put-away session
  // does: its own answer, unread, is said once and counted (`keptUnread`); a later answer of
  // a subagent the person started is said once per answer (`answerSaid` holds the count of
  // answers said for each) and counts while it stays unread (`attention`).
  private keptSaid(c: Conversation): void {
    if (!c.headless || c.kind !== 'session') return;
    let said = false;
    if (!this.keptUnread.has(c) && c.status === 'done') {
      this.keptUnread.add(c);
      said = true;
      if (c.messages.findLast((m) => m.role === 'assistant' || m.role === 'bg')?.role === 'assistant') this.finishedSaid(c);
    }
    const told = this.answerSaid.get(c) ?? new Map<Conversation, number>();
    for (const a of [...told.keys()]) if (a.closed) told.delete(a);
    for (const a of c.unreadAnswers()) {
      if (told.get(a) === a.answerCount) continue;
      told.set(a, a.answerCount);
      said = true;
      const svc = this.init.services() as { showMessage?: (t: string) => void };
      try { svc.showMessage?.(`● «${a.label}» answered — open the session to read it`); } catch { /* a toast is never fatal */ }
    }
    this.answerSaid.set(c, told);
    if (said) this.notifyChange();
  }
  private readonly keptUnread = new Set<Conversation>();
  private readonly answerSaid = new Map<Conversation, Map<Conversation, number>>();
  // Sessions put away with an answer or a result nobody has read, by id, until one is
  // opened here (`forget`). The badge counts them (`attention`); the picker's own `done`
  // is the file's. It does not outlive the process.
  private readonly unseen = new Set<string>();
  // Whether one session is owed an unread, as the list rows carry it (`SessionRow.unseen`):
  // a put-away one the bookkeeping remembers, or a live one left that holds its own
  // unread answer or a later answer of a subagent the person started. The session on
  // screen is owed nothing — `show`/`markRead` forget it.
  owedUnread(id: string): boolean {
    if (this.unseen.has(id)) return true;
    const c = this.bySession(id);
    if (!c || c.closed || c.kind !== 'session' || !c.headless) return false;
    if (this.statusOf(id) === 'waiting') return false;
    return this.keptUnread.has(c) || c.unreadAnswers().length > 0;
  }
  forget(id: string): void {
    if (this.unseen.delete(id)) this.notifyChange('attention');
  }
  // Keeps only the remembered ids among `ids` (the sessions a read of the saved list found):
  // one whose file is gone — removed, or pruned by another process — is owed to nobody.
  // Redraws once, and only when it dropped something.
  keepUnseen(ids: Iterable<string>): void {
    const keep = new Set(ids);
    let dropped = false;
    for (const id of [...this.unseen]) if (!keep.has(id)) { this.unseen.delete(id); dropped = true; }
    if (dropped) this.notifyChange('attention');
  }
  // The turns running in sessions the chat has left: work the person started that goes on
  // where they are not looking (the chat's `N in background` adds it to the tasks').
  leftRunning(): number {
    let n = 0;
    for (const c of this.convs) if (!c.closed && c.kind === 'session' && c.headless && c.busy) n++;
    return n;
  }
  // The background shells running in any live session or below one: the footer's
  // `N in background` counts them with the tasks.
  shellCount(): number {
    let n = 0;
    for (const c of this.convs) if (!c.closed) n += c.shownJobs().length;
    return n;
  }
  // What the person is owed by the sessions they are not in: the live ones left on a y/n
  // or a question, and the ones put away unread; a left session that stays loaded for a
  // subagent counts as `done` while its own answer, or a later answer of a subagent the
  // person started, is unread. The session on screen is in neither: it is not `headless`,
  // and every way onto the screen forgets its id first.
  attention(): { waiting: number; done: number } {
    let waiting = 0;
    let done = this.unseen.size;
    for (const c of this.convs) {
      if (c.closed || c.kind !== 'session' || !c.headless) continue;
      if (this.statusOf(c.sessionId) === 'waiting') waiting++;
      else if (this.keptUnread.has(c) || c.unreadAnswers().length) done++;
    }
    return { waiting, done };
  }
  // What reads the registry hears it changed: the host redraws (the footer's count, the
  // picker), then each `onChange` listener runs — each on its own, so one that throws
  // skips neither the redraw nor the others. `attention` is the bookkeeping's own news
  // (an unread mark forgotten or reconciled): it moves no conversation's drawn state, so
  // a reader that rebuilds its list may skip rebuilding the screens.
  private readonly changeListeners = new Set<(reason: ChangeReason) => void>();
  onChange(fn: (reason: ChangeReason) => void): () => void {
    this.changeListeners.add(fn);
    return () => { this.changeListeners.delete(fn); };
  }
  private notifyChange(reason: ChangeReason = 'state'): void {
    try { this.init.notify(); } catch { /* a redraw is never fatal */ }
    for (const fn of [...this.changeListeners]) {
      try { fn(reason); } catch { /* a listener is never fatal */ }
    }
  }

  show(c: Conversation): void { this.onScreen = c; }
  shown(): Conversation | null { return this.onScreen; }

  // Synchronous — it runs from `process.on('exit')` too. Every live conversation's last
  // change is written (silently) and its lock released after that save. Nothing is
  // closed: work still in flight goes on writing into the conversation it ran in.
  flushAll(): void {
    this.unhookExit?.();
    this.unhookExit = null;
    for (const c of [...this.convs]) {
      try {
        c.save({ silent: true });
        c.releaseLock();
      } catch { /* exiting: one conversation's failure never skips the others */ }
    }
  }

  // The process exits: synchronous, like `flushAll`, which it starts with — every live
  // conversation saved and its lock released. Then each child still counted, running or
  // waiting on its delay, writes its end (`task-end … stopped`, a subagent's `subagent`
  // end line) into its session's journal (through
  // its route's `raw`, the one its filtered route would not carry), so no journal ends
  // mid-task without saying why; and everything closes, deepest first — a task's turn
  // stopped as a parent's stop stops it, so it calls no tool and asks the model nothing
  // after that line (a tool already running finishes, and its `call` line is written).
  // A task still waiting on its delay has its timer cleared and its count disarmed, so it
  // never starts. A task that ends afterwards delivers nowhere and its tool reads it as
  // stopped, not failed (no toast, only the log); no session is parked or saved again (a
  // closed conversation has no listeners, and `park` skips a closed one): its lock is
  // gone by then, and another process may already hold the session.
  closeAll(reason: Extract<CloseReason, 'exit'>): void {
    // First of all: every background shell's end line is written and its group sent SIGKILL
    // before any lock is released or any child's closing line is written, so a job's end
    // precedes the closing line of the subagent that owned it, and no other process can take
    // a session while one of its jobs still writes into the journal.
    this.jobs.killAll(reason);
    this.flushAll();
    const deepestFirst: Conversation[] = [];
    const walk = (c: Conversation): void => {
      for (const child of c.children) walk(child);
      deepestFirst.push(c);
    };
    for (const c of [...this.convs]) walk(c);
    for (const c of deepestFirst) {
      if (!c.parent || c.closed) continue;
      try { c.journalStopped(reason); }
      catch { /* exiting: one journal's failure never skips the others */ }
    }
    for (const c of deepestFirst) {
      for (const [child, timer] of c.childTimers) {
        clearTimeout(timer);
        this.children.disarm(timer);
        c.childTimers.delete(child);
      }
    }
    this.watches.clear();
    // Whatever runs stops with the process, a session's turn or `!command` as well as a
    // task's: an abort kills a command's process group, which would otherwise outlive
    // us. After the save, so the aborted run's `finally` changes nothing that was
    // written; before `close`, which clears the handlers. The stop key names the
    // reason, so the journal and the export say the run stopped at exit, not by Esc; a
    // pending y/n is left as it is (unlike `stop`, which declines it).
    for (const c of deepestFirst) {
      try { if (c.abort) { c.stopKey = reason; c.abort.abort(); } } catch { /* exiting */ }
    }
    for (const c of deepestFirst) {
      try { c.close(reason); } catch { /* exiting */ }
    }
  }
}
