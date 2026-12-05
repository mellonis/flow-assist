// The words of what a kill of the daemon would end — the busy guard `serve --stop` and
// `serve --restart` ask for before they signal (`src/main.ts`). Pure over the state it is
// handed: `busyFacts` names which of the daemon's live rows a kill would end (the same
// tree and snapshot reads `backgroundInFlight` aggregates), `workInFlight` says them, and
// one line names each thing. `[]` is the only answer a kill lets past: nothing running,
// nothing ended. The words cross the wire in the daemon's `busy` answer and leave every
// door redacted, like every line of this process.
export interface FlightFacts {
  // The daemon's own conversations: `busy` while a turn runs OR waits on the person's
  // answer — a turn waiting on an ask is not ended by finishing it.
  conversations: Array<{ id: string; title?: string; busy?: boolean }>;
  // Tasks and subagents below them, `running` while their run is in flight.
  children: Array<{ id: string; label: string; running: boolean }>;
  // Background shells, `running` while the job is alive.
  jobs: Array<{ id: string; label: string; running: boolean }>;
}

export function workInFlight(state: FlightFacts): string[] {
  const words: string[] = [];
  for (const c of state.conversations) {
    if (!c.busy) continue;
    const name = c.title?.trim() || c.id;
    words.push(`a turn is running in «${name}»`);
  }
  for (const child of state.children) {
    if (!child.running) continue;
    words.push(`a child is working — «${child.label}»`);
  }
  for (const job of state.jobs) {
    if (!job.running) continue;
    words.push(`a job is running — «${job.label}»`);
  }
  return words;
}

// One row of the daemon's live list, as the mapping reads it: the wire's own
// `ConversationInfo` is one of these (the shapes fit structurally), so the daemon hands
// its hub's rows straight and a test hands the same shape with no mock between — the rule
// has one home either way.
export interface BusyRow {
  id: string;
  title?: string;
  // The conversation's OWN run: any busy kind (a turn, a shell, a command, an interactive
  // program) or its own y/n or question waiting for the person. A turn waiting on an ask
  // is not ended by finishing it, so it is busy here.
  snap: { busy: unknown; pendingConfirm: unknown; pendingQuestion: unknown };
  // Its descendants and background shells, as the tree nodes the watch draws carry them.
  tree: Array<{ key: string; label: string; kind: string; status: string; shell?: { id?: string; command?: string; running?: boolean } }>;
}

// The facts behind the words: which row a kill would end. A conversation is busy while
// its own run is on or waits on the person; a child runs while its run is in flight
// (working, waiting, asking, queued or delayed — anything but idle); a job runs while its
// process is alive (the node's own flag, the `working` status as its fallback). The
// daemon's `busy` op hands its hub's rows through here, and `workInFlight` says the words.
export function busyFacts(rows: readonly BusyRow[]): FlightFacts {
  const facts: FlightFacts = { conversations: [], children: [], jobs: [] };
  for (const c of rows) {
    facts.conversations.push({
      id: c.id,
      title: c.title,
      busy: !!c.snap.busy || !!c.snap.pendingConfirm || !!c.snap.pendingQuestion,
    });
    for (const node of c.tree) {
      if (node.kind === 'shell') {
        facts.jobs.push({ id: node.shell?.id ?? node.key, label: node.shell?.command ?? node.label, running: node.shell?.running ?? node.status === 'working' });
      } else {
        facts.children.push({ id: node.key, label: node.label, running: node.status !== 'idle' });
      }
    }
  }
  return facts;
}
