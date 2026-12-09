// The heavy window on a live transcript (conversation-types.ts, `HEAVY_KEEP_TURNS`): what
// rides BESIDE the text — a tool result's data and a view record's data — is kept for the
// live turn and the newest finished ones, and let go after that. Pure: every function
// answers a list of its own with new rows for the rows it changes; a row or record a
// drawn layout may hold is never edited.
//
// Two lists are windowed, each cut by its own turn clock:
//
//   - the transcript the chat draws (`Conversation.messages`): a turn is a RUN of view
//     records that share one `turn`, counted from the end of the list — not the `turn`
//     value itself, since a restored session's numbers restart with the live counter and
//     a new turn 1 must not join a saved turn 1 that lies older. A record with no `turn`
//     is a run of its own. The person's own `!command`/`!!command` block is never shed:
//     that output is the scrollback the design's anti-goal protects;
//   - the model's history (`Conversation.api`): a tool result carries no turn of its own,
//     so the conversation hands in the places its turns begin at (`apiStarts`); a history
//     read from a file computes them from its own messages (`historyTurnStarts`).
//
// One rule decides a turn for both clocks: a turn begins at the person's message or a
// background result, never at a `!command` — a command runs beside a turn, adds no turn
// to the live ring, and its block is exempt from the window altogether.
import { HEAVY_KEEP_TURNS, SHED, type ChatMsg, type ShedMark } from './conversation-types.js';
import { RAW_RESULT } from './tool-results.js';
import type { ChatMessage } from './agent.js';
import type { ViewRecord } from './views.js';

// A record's data as the mark counts it: its JSON length, the same measure `acceptData`
// holds it to.
function dataChars(data: unknown): number {
  if (data == null) return 0;
  try { return JSON.stringify(data)?.length ?? 0; } catch { return 0; }
}

// The transcript with every view record past the window reduced to its stub: `shed` says
// how many characters of data went and `data` is gone. A row nothing is shed from keeps its
// identity; when nothing at all is shed the list itself stands, so a caller can compare by
// identity and leave the screen alone.
export function shedViews(messages: readonly ChatMsg[]): ChatMsg[] {
  // Each record's turn as an ordinal counted from the end: records that share a `turn`
  // and stand together are one turn; a record with no `turn` is a turn of its own.
  const keyOf = (rec: ViewRecord, at: number, i: number): string =>
    typeof rec.turn === 'number' ? `turn:${rec.turn}` : `at:${at}:${i}`;
  const order = new Map<string, number>();
  let turn = -1;
  let last = '';
  for (let at = messages.length - 1; at >= 0; at--) {
    const views = messages[at]!.views;
    if (!Array.isArray(views)) continue;
    for (let i = views.length - 1; i >= 0; i--) {
      const key = keyOf(views[i] as ViewRecord, at, i);
      if (key !== last) { turn += 1; last = key; }
      order.set(`${at}:${i}`, turn);
    }
  }
  const inside = (at: number, i: number): boolean => (order.get(`${at}:${i}`) ?? 0) <= HEAVY_KEEP_TURNS;
  let changed = false;
  const next = messages.map((m, at): ChatMsg => {
    // The person's own command's block: the output is the scrollback, and the window
    // never touches it (a `!command` and a `!!command` are the same row).
    if (m.role === 'shell') return m;
    const views = m.views;
    if (!Array.isArray(views) || !views.length) return m;
    let rowChanged = false;
    const recs = (views as ViewRecord[]).map((rec, i): ViewRecord => {
      // A record already shed, one with nothing heavy, and one inside the window stand.
      if (inside(at, i) || typeof rec.shed === 'number' || rec.data == null) return rec;
      rowChanged = true;
      return shedRecord(rec);
    });
    if (!rowChanged) return m;
    changed = true;
    return { ...m, views: recs };
  });
  return changed ? next : (messages as ChatMsg[]);
}

// A record past the window: what says what it was — its kind, phase, place and turn —
// stays; the data it drew with, and so the fields its fold line was shaped by, are gone.
function shedRecord(rec: ViewRecord): ViewRecord {
  const chars = dataChars(rec.data);
  const { data: _data, ...rest } = rec;
  return { ...rest, data: undefined, shed: chars };
}

// The model's history with the data of every result older than `keepFrom` let go: the
// content the model read stays, the `raw` a later call would pipe becomes the mark.
export function shedHistory(api: readonly ChatMessage[], keepFrom: number): ChatMessage[] {
  if (keepFrom <= 0) return api as ChatMessage[];
  let changed = false;
  const next = api.map((m, i): ChatMessage => {
    if (i >= keepFrom) return m;
    const raw = m[RAW_RESULT];
    if (typeof raw !== 'string') return m;
    changed = true;
    const { [RAW_RESULT]: _raw, ...rest } = m;
    return { ...rest, [SHED]: { raw: raw.length } satisfies ShedMark };
  });
  return changed ? next : (api as ChatMessage[]);
}

// A message a turn can begin at for the window: the person's message or a background
// result. A `!command` is not a turn — it runs beside one and begins nothing.
const beginsTurn = (m: ChatMessage): boolean => m.role === 'user' || m.role === 'bg';
// The places the newest `keepTurns + 1` turns begin at in a history read from a file,
// ascending: the cut the live ring would have had at the same point. Empty where the
// history holds no turn.
export function historyTurnStarts(api: readonly ChatMessage[], keepTurns: number = HEAVY_KEEP_TURNS): number[] {
  const starts: number[] = [];
  for (let i = api.length - 1; i >= 0 && starts.length < keepTurns + 1; i--) {
    if (beginsTurn(api[i]!)) starts.push(i);
  }
  return starts.reverse();
}
