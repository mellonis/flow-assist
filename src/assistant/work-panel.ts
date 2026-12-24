// The work picker's rows: the session's subagents and background shells as one list the
// picker draws under its two group headers. Pure — data in, rows out, no app import:
// the picker maps the live tree and the host jobs into `WorkSub` and `WorkJob` and
// draws what this returns as the panel's rows.
//
// A row is ended when its state is an end word (`ended …`, `exited …`, `killed …`);
// every other state — `running`, `stopping`, `waiting …` — is live, and an ended row
// sits after the live ones of its group, input order kept inside each.
//
// The detail words: a subagent's is its state — `running` (with its running title,
// `running — <title>`, when it has one), `waiting for you — <title>`, `ended —
// <verdict>` — and a row the person must answer (`asking`) says `? waiting for you`
// and takes the `warn` tone. A shell's is `<state> — <owner>`. The renderer cuts long
// rows, not this mapping.
//
// A row is quiet when it is not work to look at: a subagent asleep (`sleeping`) or done
// answering (`answered`), a shell that has ended — the rows the strip folds while it
// shows work only (`activeOnly`). A row that waits on the person is never quiet, what
// its state word says: the strip never folds a thing an answer is owed to.

export interface WorkSub { key: string; path: readonly string[]; state: string; asking: boolean; title?: string }
export interface WorkJob { id: string; command: string; state: string; owner: string }
export interface WorkRow { id: string; group: 'subagents' | 'shells'; text: string; detail?: string; tone?: 'ok' | 'warn' | 'error' }
export type WorkRowsOpts = { activeOnly?: boolean };

const ENDED_STATE = /^(ended|exited|killed)/;
// The subagent states that are not work on screen: asleep, or an answer already given.
const QUIET_SUB_STATE = /^(sleeping|answered)(?:\s|$)/;

const subRow = (s: WorkSub): WorkRow => ({
  id: `sub:${s.key}`,
  group: 'subagents',
  text: s.path.join(' › '),
  detail: s.asking ? '? waiting for you' : s.state === 'running' && s.title ? `running — ${s.title}` : s.state,
  ...(s.asking ? { tone: 'warn' as const } : {}),
});

const jobRow = (j: WorkJob): WorkRow => ({
  id: `shell:${j.id}`,
  group: 'shells',
  text: `${j.id} · ${j.command}`,
  detail: `${j.state} — ${j.owner}`,
});

// Whether a row is one the strip hides while it shows work only: a subagent asleep or
// answered — never one that waits on the person (`? waiting for you`, the `warn` tone) —
// or a shell that has ended. Read off the row's own words, the ones the person sees.
export const quietWorkRow = (r: WorkRow): boolean => (r.group === 'subagents'
  ? r.tone !== 'warn' && QUIET_SUB_STATE.test(r.detail ?? '')
  : ENDED_STATE.test(r.detail ?? ''));

// The count beside a tab's name: the rows it shows and, when the strip folds quiet rows,
// how many it folds — `Subagents (2)`, `Subagents (2 +1)`.
export const workTabLabel = (name: string, shown: number, hidden: number): string =>
  (hidden > 0 ? `${name} (${shown} +${hidden})` : `${name} (${shown})`);

// `now` is accepted so the caller passes its clock uniformly; the mapping does no clock
// math — the words are the state words as given. `activeOnly` leaves out the quiet rows;
// without it every row is returned, the ended ones last in their group.
export function workRows(subs: readonly WorkSub[], jobs: readonly WorkJob[], now?: number, opts: WorkRowsOpts = {}): WorkRow[] {
  void now;
  const byState = <T,>(items: readonly T[], state: (t: T) => string, toRow: (t: T) => WorkRow): WorkRow[] =>
    [...items.filter((t) => !ENDED_STATE.test(state(t))), ...items.filter((t) => ENDED_STATE.test(state(t)))].map(toRow);
  const rows = [...byState(subs, (s) => s.state, subRow), ...byState(jobs, (j) => j.state, jobRow)];
  return opts.activeOnly ? rows.filter((r) => !quietWorkRow(r)) : rows;
}
