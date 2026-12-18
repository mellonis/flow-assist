// What the screen holds in place of the brain's live object: a conversation's id, the
// fields its screen reads (the push's snapshot) and methods that are BrainClient verbs.
// Every read is the drawn snapshot; every write is a verb, so a target holds no copy of
// the brain's state that could drift from it and needs no brain of its own. The child
// slot, the schedule and the journal line live behind `startChild`: a target passes the
// whole spec and keeps none of the bookkeeping.
//
// The rule of what rides the handle: the handle is DISPLAY + the writes whose identity at
// send must be the screen's — send, enqueue, the asks and the turn verbs carry `target.id`,
// because an answer must land wherever the ask is. The drop rule below is that one
// identity-at-send mechanism. What rides the CLIENT instead is the transport and the
// client's own view state: `connection`, the event stream, the read-side list, the
// uploaded screen (`setScreen`), and the `!!` terminal's own pair
// (`shellEnv` / `interactive*`), which the terminal drives at its own pace. A call naming
// ANOTHER conversation is a one-off id and stays a direct `client` call — none of their
// answers reaches onto the screen beyond the brain's own words and a cache keyed to the
// conversation they read. Where each one is (src/plugins/assistant.ts): a picker row's
// `rename`/`remove`/`moveToProject` (a.id), a pushed `openScreen` request answered for
// its own conversation (`screenOpened(ev.id)`), the job list read for a row of the work
// picker and the kills it confirms (`jobs`/`killJob` under `asked.key`, and the shells
// `askLeave` stops — `killJob(at)`), and one keyed completion a run owns: the `!!`
// terminal's (`runShellCommand`), its pair above paced by the terminal so no one verb
// carries the run.
import type {
  AnswerOutcome, AttachImageOutcome, BrainClient, ChildDraw, ContextData,
  ConvDraw, ForkOutcome, JobRow, MarkReadOutcome, MemoryData, OpenOutcome, TokenUsage,
  WriteOutcome,
} from '../server/protocol.js';

// The leaf shapes ride the verb signatures themselves (one source per name); none of
// them is imported from the assistant tree — the client's module graph stays free of it.
type SendOptions = NonNullable<Parameters<BrainClient['send']>[2]>;
type AskState = Parameters<BrainClient['setQuestion']>[1];
type AskQuestion = Parameters<BrainClient['askUser']>[1][number];
type AutoMode = Parameters<BrainClient['setAutoMode']>[1];
type CdTarget = Parameters<BrainClient['setCwd']>[1];
type StartChildSpec = Parameters<BrainClient['startChild']>[1];
type NewSessionCarry = NonNullable<Parameters<BrainClient['newSession']>[0]>;

export class ChatTarget {
  // The last snapshot the push handed over, and the children it carried by node.
  private draw: ConvDraw;
  private readonly childDraws = new Map<string, ChildDraw>();
  private readonly off: () => void;
  private live = true;

  constructor(private readonly client: BrainClient, readonly id: string) {
    this.draw = client.draw(id);
    this.adopt();
    this.off = client.subscribe(() => this.adopt());
  }

  // The screen has drawn another conversation: the target it leaves stops drawing and
  // sends nothing, and a reply still on its way is dropped rather than applied to the
  // conversation the screen holds now.
  dispose(): void {
    if (!this.live) return;
    this.live = false;
    this.off();
  }

  // ── the snapshot's fields — a field the brain has not answered yet has no value; the
  // target never fills one in of its own.
  get snapshot(): ConvDraw { return this.draw; }
  get sessionId(): string | undefined { return this.draw.sessionId; }
  get title(): string | undefined { return this.draw.title; }
  get project(): string | null | undefined { return this.draw.project; }
  // The EFFECTIVE values a turn runs, and beside them the person's own choice over the
  // default (`modelSet`/`effortSet` — absent is the default), which is what a picker
  // marks as the session's.
  get model(): string | undefined { return this.draw.model; }
  // The provider the conversation's model vocabulary is scoped to — what role words
  // and bare ids resolve against. A read of the drawn snapshot, like every field
  // above; a brain that has not answered has no value here.
  providerOf(): string | undefined { return this.draw.provider; }
  get modelSet(): string | undefined { return this.draw.modelSet; }
  get effort(): string | undefined { return this.draw.effort; }
  get effortSet(): string | undefined { return this.draw.effortSet; }
  get summary(): string | undefined { return this.draw.summary; }
  get usage(): TokenUsage | null | undefined { return this.draw.usage; }
  get segmentStartedAt(): number | undefined { return this.draw.segmentStartedAt; }
  // The images attached to the conversation, as the push lists them; an unanswered read
  // has no value here either — a reader that wants "none known" says `?? []` itself.
  get images(): ConvDraw['images'] { return this.draw.images; }
  // What each of those image tokens stands for: its file's name and size, the same window
  // `images` names. Same rule as above — absent is a brain that has not answered.
  get imageBriefs(): ConvDraw['imageBriefs'] { return this.draw.imageBriefs; }
  // Whether Esc / Ctrl+C have something to stop right now: the same field the key paths
  // claim on, never `busy` — a run that goes on after its abort holds NO keys.
  get canStop(): boolean { return this.draw.canStop; }
  // The rest of the drawn state the screen reads: the live tree, the ask that reaches the
  // person, the turn's own marks and the `/btw` asides. Same fields, same names — a read
  // the brain has not answered is empty, never a value the target makes up.
  get tree(): ConvDraw['tree'] { return this.draw.tree; }
  get status(): ConvDraw['status'] { return this.draw.status; }
  get ask(): ConvDraw['ask'] { return this.draw.ask; }
  get pendingConfirm(): ConvDraw['pendingConfirm'] { return this.draw.pendingConfirm; }
  get pendingQuestion(): ConvDraw['pendingQuestion'] { return this.draw.pendingQuestion; }
  get queued(): ConvDraw['queued'] { return this.draw.queued; }
  get autoMode(): ConvDraw['autoMode'] { return this.draw.autoMode; }
  get continueOffer(): boolean { return this.draw.continueOffer; }
  get busy(): ConvDraw['busy'] { return this.draw.busy; }
  get btwPending(): number { return this.draw.btwPending ?? 0; }
  get btwDialog(): ConvDraw['btwDialog'] { return this.draw.btwDialog ?? null; }
  get lastEnd(): ConvDraw['lastEnd'] { return this.draw.lastEnd ?? null; }
  get notice(): ConvDraw['notice'] { return this.draw.notice ?? null; }

  // ── the children the push carries: the watch draws their rows and the ask parked in
  // them. The `childListing` verb answers the ended lists beside them.
  get children(): readonly ChildDraw[] { return [...this.childDraws.values()]; }
  child(node: string): ChildDraw | undefined { return this.childDraws.get(node); }

  // ── the verbs … turn
  send(text: string, opts?: SendOptions): Promise<boolean | null> { return this.verb(() => this.client.send(this.id, text, opts)); }
  enqueue(text: string): void { if (this.live) this.client.enqueue(this.id, text); }
  stop(key: string): void { if (this.live) this.client.stop(this.id, key); }
  shell(cmd: string, opts?: { background?: boolean }): Promise<WriteOutcome | null> { return this.verb(() => this.client.shell(this.id, cmd, opts)); }
  jobs(): Promise<JobRow[] | null> { return this.verb(() => this.client.jobs(this.id)); }
  killJob(name: string): Promise<WriteOutcome | null> { return this.verb(() => this.client.killJob(this.id, name)); }
  pushPrompt(line: string): Promise<WriteOutcome | null> { return this.verb(() => this.client.pushPrompt(this.id, line)); }
  takeBackLast(): Promise<Awaited<ReturnType<BrainClient['takeBackLast']>> | null> { return this.verb(() => this.client.takeBackLast(this.id)); }
  takeBackAllOwn(): Promise<Awaited<ReturnType<BrainClient['takeBackAllOwn']>> | null> { return this.verb(() => this.client.takeBackAllOwn(this.id)); }
  restoreQueue(): Promise<Awaited<ReturnType<BrainClient['restoreQueue']>> | null> { return this.verb(() => this.client.restoreQueue(this.id)); }
  holdQueue(): Promise<WriteOutcome | null> { return this.verb(() => this.client.holdQueue(this.id)); }
  releaseQueue(): Promise<WriteOutcome | null> { return this.verb(() => this.client.releaseQueue(this.id)); }

  // ── the verbs … asks
  answerConfirm(ok: boolean, opts?: Parameters<BrainClient['answerConfirm']>[2]): Promise<AnswerOutcome | null> { return this.verb(() => this.client.answerConfirm(this.id, ok, opts)); }
  answerAsk(text: string, opts?: Parameters<BrainClient['answerAsk']>[2]): Promise<AnswerOutcome | null> { return this.verb(() => this.client.answerAsk(this.id, text, opts)); }
  setQuestion(state: AskState, opts?: Parameters<BrainClient['setQuestion']>[2]): Promise<AnswerOutcome | null> { return this.verb(() => this.client.setQuestion(this.id, state, opts)); }
  answerQuestion(state: AskState, opts?: Parameters<BrainClient['answerQuestion']>[2]): Promise<AnswerOutcome | null> { return this.verb(() => this.client.answerQuestion(this.id, state, opts)); }
  stepParentAsk(state: AskState, opts?: Parameters<BrainClient['stepParentAsk']>[2]): Promise<AnswerOutcome | null> { return this.verb(() => this.client.stepParentAsk(this.id, state, opts)); }
  setAutoMode(mode: AutoMode): Promise<WriteOutcome | null> { return this.verb(() => this.client.setAutoMode(this.id, mode)); }
  askConfirm(request: { title: string; line: string; hint: string }, name?: 'agent' | 'skill'): Promise<boolean | null> { return this.verb(() => this.client.askConfirm(this.id, request, name)); }
  askUser(questions: AskQuestion[]): Promise<AskState | null> { return this.verb(() => this.client.askUser(this.id, questions)); }

  // ── the verbs … the conversation and its session
  note(text: string): Promise<WriteOutcome | null> { return this.verb(() => this.client.note(this.id, text)); }
  // The `/usage` body, under the drop rule like every verb: its answer is always a
  // string while the screen holds the target — the busy table resolves every terminal
  // case ('no answer in time', refused, lost) into one — and null is what the drop rule
  // says of a reply for a screen that has left, dropped rather than applied.
  usageBlock(arg: string): Promise<string | null> { return this.verb(() => this.client.usage(this.id, arg)); }
  pluginNote(text: string): Promise<WriteOutcome | null> { return this.verb(() => this.client.pluginNote(this.id, text)); }
  setDraft(text: string): Promise<WriteOutcome | null> { return this.verb(() => this.client.setDraft(this.id, text)); }
  compact(): Promise<WriteOutcome | null> { return this.verb(() => this.client.compact(this.id)); }
  btw(text: string): Promise<WriteOutcome | null> { return this.verb(() => this.client.btw(this.id, text)); }
  markSeen(): Promise<MarkReadOutcome | null> { return this.verb(() => this.client.markRead(this.id)); }
  answerSeen(node: string): Promise<WriteOutcome | null> { return this.verb(() => this.client.answerSeen(this.id, node)); }
  attachImage(path: string): Promise<AttachImageOutcome | null> { return this.verb(() => this.client.attachImage(this.id, path)); }
  setCwd(target: CdTarget): Promise<Awaited<ReturnType<BrainClient['setCwd']>> | null> { return this.verb(() => this.client.setCwd(this.id, target)); }
  setModel(model: string | null): Promise<WriteOutcome | null> { return this.verb(() => this.client.setModel(this.id, model)); }
  setEffort(effort: string | null): Promise<WriteOutcome | null> { return this.verb(() => this.client.setEffort(this.id, effort)); }
  context(): Promise<ContextData | null> { return this.verb(() => this.client.context(this.id)); }
  memory(): Promise<MemoryData | null> { return this.verb(() => this.client.memory(this.id)); }
  forgetMemory(facts: Parameters<BrainClient['forgetMemory']>[1]): Promise<WriteOutcome | null> { return this.verb(() => this.client.forgetMemory(this.id, facts)); }
  acceptMemory(facts: Parameters<BrainClient['acceptMemory']>[1]): Promise<WriteOutcome | null> { return this.verb(() => this.client.acceptMemory(this.id, facts)); }
  engine(): Promise<Awaited<ReturnType<BrainClient['engine']>> | null> { return this.verb(() => this.client.engine(this.id)); }

  // ── the verbs … children
  // The whole spec goes to the brain: the person's line, the policy, the auto mode and
  // the child's slot are all decided where the child runs.
  startChild(spec: StartChildSpec): Promise<Awaited<ReturnType<BrainClient['startChild']>> | null> { return this.verb(() => this.client.startChild(this.id, spec)); }
  childListing(): Promise<Awaited<ReturnType<BrainClient['children']>> | null> { return this.verb(() => this.client.children(this.id)); }
  tellChild(node: string, text: string): Promise<WriteOutcome | null> { return this.verb(() => this.client.tellChild(this.id, node, text)); }
  stopChild(node: string | null): Promise<WriteOutcome | null> { return this.verb(() => this.client.stopChild(this.id, node)); }
  closeChild(node: string): Promise<WriteOutcome | null> { return this.verb(() => this.client.closeChild(this.id, node)); }
  jobOutput(name: string): Promise<Awaited<ReturnType<BrainClient['jobOutput']>> | null> { return this.verb(() => this.client.jobOutput(this.id, name)); }
  // Outside data into this conversation's inbox: the host's own channel, framed as data
  // and never the person's words.
  post(text: string): Promise<WriteOutcome | null> { return this.verb(() => this.client.post(this.id, text)); }

  // ── the verbs … lifecycle and the picker
  // The brain's on-screen pointer moves to this conversation: the toasts that name a
  // session and the wake rules read it, and an end that lands while the screen SHOWS it
  // is seen at its landing. `end: false` says the screen draws this conversation but not
  // its end right now — a cover is over it, or the chat is closed — and what lands stays
  // unread until the screen shows it again. The screen says it at every adoption and at
  // every change of what covers it.
  show(opts?: { end?: boolean }): Promise<OpenOutcome | null> { return this.verb(() => this.client.show(this.id, opts)); }
  fork(kind: 'fork' | 'btw', text?: string): Promise<ForkOutcome | null> { return this.verb(() => this.client.fork(this.id, kind, text)); }
  close(kind: 'park' | 'clear'): Promise<WriteOutcome | null> { return this.verb(() => this.client.close(this.id, kind)); }
  retire(): Promise<WriteOutcome | null> { return this.verb(() => this.client.retire(this.id)); }
  persist(): Promise<WriteOutcome | null> { return this.verb(() => this.client.persist(this.id)); }
  newSession(carry?: NewSessionCarry): Promise<{ id: string } | null> { return this.verb(() => this.client.newSession(carry)); }
  sessions(): Promise<Awaited<ReturnType<BrainClient['sessions']>> | null> { return this.verb(() => this.client.sessions()); }
  rename(title: string): Promise<WriteOutcome | null> { return this.verb(() => this.client.rename(this.id, title)); }

  // A verb sent for this target: its answer or its refusal, taken only while the screen
  // still holds it — null is "the screen has left", never something the brain said, and
  // never a second send to settle it. A rejection is a reply too: one that arrives after
  // the screen left is dropped with the answer, one that arrives while it is held is the
  // brain's own error to say.
  private async verb<T>(run: () => Promise<T>): Promise<T | null> {
    if (!this.live) return null;
    try {
      const got = await run();
      return this.live ? got : null;
    } catch (e) {
      if (!this.live) return null;
      throw e;
    }
  }

  private adopt(): void {
    this.draw = this.client.draw(this.id);
    this.childDraws.clear();
    for (const child of this.draw.children ?? []) this.childDraws.set(child.node, child);
  }
}
