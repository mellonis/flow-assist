// The words of what a kill of the daemon would end — the busy guard `serve --stop` and
// `serve --restart` ask for before they signal (`src/main.ts`). Pure over the state it is
// handed: the daemon names its facts (its hub's live work — the same tree and snapshot
// reads `backgroundInFlight` aggregates), this says them, and one line names each thing a
// kill ends. `[]` is the only answer a kill lets past: nothing running, nothing ended.
// The words cross the wire in the daemon's `busy` answer and leave every door redacted,
// like every line of this process.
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
