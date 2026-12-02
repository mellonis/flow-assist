// The brain client that runs in this process: the read/write surface of `./protocol.ts`
// over a live `Brain` (`src/assistant/brain.ts`). The chat drives its conversations
// through it; a socket client implements the same interface over a daemon, and the chat
// is put behind one or the other when it is built.
//
// The client adds no policy of its own: a verb is the conversation's own method, and what
// waits, what runs and how a run's end moves the queue stay in the brain
// (`Conversation.afterTurn`). Its work is to name conversations by a stable id, to tell
// the read side when one of them changes, and to turn what a conversation reports into
// data events.
import type { Brain } from '../assistant/brain.js';
import type { Conversation } from '../assistant/conversation.js';
import type { AskState } from '../assistant/ask.js';
import type { ChatMsg, PendingConfirm } from '../assistant/conversation-types.js';
import type { BrainClient, BrainEvent, BrainSnapshot, AskData, ConversationInfo, RowData } from './protocol.js';

// The line a y/n puts in front of the person: the host's own title when it has one, else
// the command the call stands for, else the tool and its arguments.
const confirmBody = (r: PendingConfirm): string =>
  r.title ?? r.command ?? r.line ?? `${r.name}(${r.args})`;

// The question on the page the person is on: a wizard past its last page shows the
// submit page, whose own words are the last question's.
const questionBody = (s: AskState): string =>
  s.questions[Math.min(Math.max(s.index, 0), s.questions.length - 1)]?.question ?? '';

// A question's state with the person's words as the answer of the page on screen: the
// free-text answer a client gives a question it does not step key by key.
function answeredBy(state: AskState, text: string): AskState {
  const at = Math.min(Math.max(state.index, 0), state.questions.length - 1);
  const question = state.questions[at];
  if (!question) return { ...state, done: true };
  return { ...state, done: true, answers: [{ question: question.question, labels: [], other: text }] };
}

export class LocalBrainClient implements BrainClient {
  // Each live conversation's id for as long as it lives here: its session id once it has
  // one, its process key before. Pinned at first sight, so a conversation that gains its
  // session id mid-turn does not change its name under a client.
  private readonly ids = new Map<Conversation, string>();
  // What tells the client a conversation moved: its own subscription (rows, queue, ask,
  // busy) and the events it reports.
  private readonly watched = new Map<Conversation, () => void>();
  // The display rows last sent for a conversation, to send them once per change.
  private readonly lastRows = new WeakMap<Conversation, readonly ChatMsg[]>();
  private readonly listeners = new Set<() => void>();
  private readonly eventListeners = new Set<(ev: BrainEvent) => void>();
  private snap: BrainSnapshot | null = null;

  constructor(private readonly brain: Brain) {
    // The registry's own changes — a session parked, a kept one moved to waiting — move the
    // list and its statuses; the conversations' own changes are watched below.
    brain.registry.onChange(() => this.tell());
  }

  // ── the read side
  snapshot(): BrainSnapshot {
    this.sync();
    return (this.snap ??= { conversations: this.brain.registry.live().filter((c) => !c.closed).map((c) => this.info(c)) });
  }

  subscribe(fn: () => void): () => void {
    this.sync();
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  // ── the live stream
  events(fn: (ev: BrainEvent) => void): () => void {
    this.sync();
    this.eventListeners.add(fn);
    // What a conversation already holds: a client that arrives mid-session draws the
    // transcript it missed, not only the rows that follow.
    for (const c of this.brain.registry.live()) {
      if (c.closed) continue;
      const rows = c.getSnapshot().messages;
      if (rows.length) fn({ type: 'rows', id: this.idOf(c), rows: [...rows] as RowData[] });
    }
    return () => { this.eventListeners.delete(fn); };
  }

  // A toast the host raised through the services the brain reads — a session left waiting,
  // a background shell's end, a session that finished, a child that answered: a client
  // that draws its own toasts hears it here.
  toast(text: string): void {
    this.fire({ type: 'toast', text });
  }

  // ── the write side
  send(id: string, text: string, opts?: { steered?: boolean; fromInbox?: boolean }): Promise<void> {
    const c = this.resolve(id);
    // `Conversation.send` starts the turn synchronously and its promise settles at the
    // turn's end; this verb answers as the turn is accepted, and the end arrives as an
    // event. A turn that fails says so in its own end, never as a rejected verb.
    void c.send(text, opts).catch(() => { /* the turn's end carries the failure */ });
    return Promise.resolve();
  }

  stop(id: string, key: string): void {
    this.resolve(id).stop(key);
  }

  answerConfirm(id: string, ok: boolean): void {
    this.resolve(id).answerConfirm(ok);
  }

  // The person's words instead of a step through the keys: the conversation's own question
  // (the model's `ask_user`) first, else the question a child put up the tree.
  answerAsk(id: string, text: string): void {
    const c = this.resolve(id);
    if (c.question) { c.answerQuestion(answeredBy(c.question.state, text)); return; }
    if (c.parentAsk) { c.stepParentAsk(answeredBy(c.parentAsk.state, text)); return; }
  }

  enqueue(id: string, text: string): void {
    this.resolve(id).enqueue(text);
  }

  // ── the conversations this client knows
  // The id a conversation is known by: its session id once it has one, its process key
  // before — pinned when the client first meets it, so the events of one conversation
  // always carry one name.
  private idOf(c: Conversation): string {
    let id = this.ids.get(c);
    if (!id) {
      id = c.sessionId || c.key;
      this.ids.set(c, id);
    }
    return id;
  }

  // The live conversation an id names: its pinned id, its session id or its process key.
  private resolve(id: string): Conversation {
    this.sync();
    const c = this.brain.registry.live().find((x) => this.idOf(x) === id || x.sessionId === id || x.key === id);
    if (!c) throw new Error(`no live conversation ${id}`);
    return c;
  }

  // Watches every live conversation and forgets a closed one: what the read side lists and
  // the stream reports.
  private sync(): void {
    const live = this.brain.registry.live().filter((c) => !c.closed);
    let moved = false;
    for (const c of live) {
      if (this.watched.has(c)) continue;
      this.watch(c);
      moved = true;
    }
    for (const c of [...this.watched.keys()]) {
      if (!c.closed) continue;
      this.unwatch(c);
      moved = true;
    }
    // A conversation joining or leaving moves the list. Being called from a snapshot read,
    // this does not tell the listeners — the reader is holding the new list already.
    if (moved) this.snap = null;
  }

  private watch(c: Conversation): void {
    const offs: Array<() => void> = [];
    offs.push(c.subscribe(() => this.conversationChanged(c)));
    offs.push(c.on('turn-end', (ev) => this.fire({ type: 'turn-end', id: this.idOf(c), end: ev.end })));
    offs.push(c.on('confirm', (ev) => { if (ev.request) this.fire({ type: 'ask', id: this.idOf(c), kind: 'confirm', body: confirmBody(ev.request) }); }));
    offs.push(c.on('question', (ev) => {
      if (ev.state) this.fire({ type: 'ask', id: this.idOf(c), kind: 'question', body: questionBody(ev.state) });
    }));
    // A question a child put up the tree, which waits for the person.
    offs.push(c.on('ask-parent', (ev) => { if (ev.ask) this.fire({ type: 'ask', id: this.idOf(c), kind: 'user', body: ev.ask.text }); }));
    offs.push(c.on('closed', () => { this.unwatch(c); this.tell(); }));
    this.watched.set(c, () => { for (const off of offs) off(); });
    // Its rows are read from its own snapshot; nothing is sent until it moves.
    this.lastRows.set(c, c.getSnapshot().messages);
  }

  private unwatch(c: Conversation): void {
    this.watched.get(c)?.();
    this.watched.delete(c);
    this.ids.delete(c);
  }

  private conversationChanged(c: Conversation): void {
    const snap = c.getSnapshot();
    if (this.eventListeners.size && snap.messages !== this.lastRows.get(c)) {
      this.lastRows.set(c, snap.messages);
      this.fire({ type: 'rows', id: this.idOf(c), rows: [...snap.messages] as RowData[] });
    }
    this.tell();
  }

  // The list changed: the next read builds it again and every subscriber hears of it.
  private tell(): void {
    this.snap = null;
    for (const fn of [...this.listeners]) {
      try { fn(); } catch { /* a listener is never fatal */ }
    }
  }

  private fire(ev: BrainEvent): void {
    for (const fn of [...this.eventListeners]) {
      try { fn(ev); } catch { /* an event listener is never fatal */ }
    }
  }

  // One conversation as the read side lists it. The status is the picker's, not the
  // conversation's own: a session with a child at work reads `working` (`statusOf`).
  private info(c: Conversation): ConversationInfo {
    const offered = c.offered();
    // The conversation's own y/n or question first — what the chat draws in the field's
    // place — then the oldest a child put below it.
    const ask: AskData | null = c.confirmDrawn
      ? { kind: 'confirm', body: confirmBody(c.confirmDrawn), path: [] }
      : c.questionDrawn
        ? { kind: 'question', body: questionBody(c.questionDrawn), path: [] }
        : offered
          ? offered.kind === 'confirm'
            ? { kind: 'confirm', body: confirmBody(offered.request), path: offered.path }
            : { kind: 'user', body: offered.request.text, path: offered.path }
          : null;
    return {
      id: this.idOf(c),
      title: c.title,
      status: (c.sessionId ? this.brain.registry.statusOf(c.sessionId) : c.status) ?? c.status,
      tree: c.tree(),
      queue: c.queue.map((q) => (q.hold ? { text: q.text, hold: true } : { text: q.text })),
      ask,
    };
  }
}
