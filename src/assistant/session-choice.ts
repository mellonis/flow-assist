// What `/resume` numbers, as a pure selection over the list the brain sends: no disk
// here, so a screen can decide over `client.sessions()`.

// The current project's sessions, in the list's order — what `/resume` numbers and what
// the start screen counts. Another project's conversation is never offered in its place:
// the picker's `all` reaches those. An archived session is left out too: its journals are
// `.gz` on disk, so there is nothing to resume into until the picker unarchives it, and
// its row lives in the picker's archived scope alone.
export function projectSessions<T extends { project: string | null; archived?: unknown }>(list: T[], project: string | null): T[] {
  return list.filter((s) => s.project === project && !s.archived);
}
