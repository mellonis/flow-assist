// What the screen holds in place of the brain's live object: a conversation's id, the
// fields its screen reads (the push's snapshot) and methods that are BrainClient verbs.
// Every read is the drawn snapshot; every write is a verb, so a target holds no copy of
// the brain's state that could drift from it and needs no brain of its own. The child
// slot, the schedule and the journal line live behind `startChild`: a target passes the
// whole spec and keeps none of the bookkeeping.
import type {
  AttachImageOutcome, BrainClient, ChildDraw, ContextData, ConvDraw, MarkReadOutcome,
  StartChildOutcome, StartChildSpec, WriteOutcome,
} from '../server/protocol.js';
import type { TokenUsage } from '../assistant/agent.js';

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

  // ── the snapshot's fields
  get snapshot(): ConvDraw { return this.draw; }
  get sessionId(): string | undefined { return this.draw.sessionId; }
  get title(): string { return this.draw.title ?? ''; }
  get project(): string | null { return this.draw.project ?? null; }
  get model(): string | undefined { return this.draw.model; }
  get effort(): string | undefined { return this.draw.effort; }
  get summary(): string { return this.draw.summary ?? ''; }
  get usage(): TokenUsage | null { return this.draw.usage ?? null; }
  get segmentStartedAt(): number { return this.draw.segmentStartedAt ?? 0; }
  get images(): readonly number[] { return this.draw.images ?? []; }

  // ── the children the push carries
  get children(): readonly ChildDraw[] { return [...this.childDraws.values()]; }
  child(node: string): ChildDraw | undefined { return this.childDraws.get(node); }

  // ── the verbs
  note(text: string): Promise<WriteOutcome | null> { return this.verb(() => this.client.note(this.id, text)); }
  compact(): Promise<WriteOutcome | null> { return this.verb(() => this.client.compact(this.id)); }
  btw(text: string): Promise<WriteOutcome | null> { return this.verb(() => this.client.btw(this.id, text)); }
  markSeen(): Promise<MarkReadOutcome | null> { return this.verb(() => this.client.markRead(this.id)); }
  attachImage(path: string): Promise<AttachImageOutcome | null> { return this.verb(() => this.client.attachImage(this.id, path)); }
  // The whole spec goes to the brain: the person's line, the policy, the auto mode and
  // the child's slot are all decided where the child runs.
  startChild(spec: StartChildSpec): Promise<StartChildOutcome | null> { return this.verb(() => this.client.startChild(this.id, spec)); }
  tellChild(node: string, text: string): Promise<WriteOutcome | null> { return this.verb(() => this.client.tellChild(this.id, node, text)); }
  stopChild(node: string | null): Promise<WriteOutcome | null> { return this.verb(() => this.client.stopChild(this.id, node)); }
  setModel(model: string | null): Promise<WriteOutcome | null> { return this.verb(() => this.client.setModel(this.id, model)); }
  setEffort(effort: string | null): Promise<WriteOutcome | null> { return this.verb(() => this.client.setEffort(this.id, effort)); }
  context(): Promise<ContextData | null> { return this.verb(() => this.client.context(this.id)); }

  // A verb sent for this target, its answer taken only while the screen still holds it:
  // null is "the screen has left" — never a refusal the brain did not make, and never a
  // second send to settle it.
  private async verb<T>(run: () => Promise<T>): Promise<T | null> {
    if (!this.live) return null;
    const got = await run();
    return this.live ? got : null;
  }

  private adopt(): void {
    this.draw = this.client.draw(this.id);
    this.childDraws.clear();
    for (const child of this.draw.children ?? []) this.childDraws.set(child.node, child);
  }
}
