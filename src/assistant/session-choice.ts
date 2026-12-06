// What `/resume` numbers, as a pure selection over the list the brain sends: no disk
// here, so a screen can decide over `client.sessions()`.

// The current project's sessions, in the list's order — what `/resume` numbers. Another
// project's conversation is never offered in its place: the picker's `all` reaches those.
export function projectSessions<T extends { project: string | null }>(list: T[], project: string | null): T[] {
  return list.filter((s) => s.project === project);
}
