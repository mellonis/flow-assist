// What a start continues and what `/resume` numbers, as pure selections over the list
// the brain sends: no disk here, so a screen can decide over `client.sessions()`.

// The current project's sessions, in the list's order — what a start continues and
// what `/resume` numbers. Another project's conversation is never offered in its
// place: the picker's `all` reaches those.
export function projectSessions<T extends { project: string | null }>(list: T[], project: string | null): T[] {
  return list.filter((s) => s.project === project);
}

// What a start continues: the newest session of the current project, unless it was
// cleared. A project with none continues nothing — a new session starts — and no
// project is a project of its own (the top level's sessions).
export function pickToContinue<T extends { project: string | null; closed?: boolean }>(list: T[], project: string | null): T | null {
  const last = projectSessions(list, project)[0];
  return !last || last.closed ? null : last;
}
