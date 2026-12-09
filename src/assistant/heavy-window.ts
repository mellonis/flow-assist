// The heavy window on a live transcript (conversation-types.ts, `HEAVY_KEEP_TURNS`): what
// rides BESIDE the text — a tool result's data and a view record's data — is kept for the
// live turn and the newest finished ones, and let go after that. Pure: every function
// answers a list of its own with new rows for the rows it changes; a row or record a
// drawn layout may hold is never edited.
//
// Two lists are windowed, each cut by its own turn clock:
//
//   - the transcript the chat draws (`Conversation.messages`): a view record carries
//     `turn`, and the window is the newest `HEAVY_KEEP_TURNS + 1` of them as they STAND in
//     the list — a restored session's turn numbers need not meet the live counter's for
//     the same window to hold;
//   - the model's history (`Conversation.api`): a tool result carries no turn of its own,
//     so the conversation hands in the place the oldest kept turn begins at (its
//     `apiStarts`); a history read from a file is cut by the save's own turn rule
//     (`historyKeepFrom`).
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
  // The turns whose data the window keeps, newest first: a record with no `turn` (a
  // session written before the field) is counted by its place, one key per record.
  const keyOf = (rec: ViewRecord, at: number, i: number): string =>
    typeof rec.turn === 'number' ? `turn:${rec.turn}` : `at:${at}:${i}`;
  const keep = new Set<string>();
  for (let at = messages.length - 1; at >= 0 && keep.size < HEAVY_KEEP_TURNS + 1; at--) {
    const views = messages[at]!.views;
    if (!Array.isArray(views)) continue;
    (views as ViewRecord[]).forEach((rec, i) => keep.add(keyOf(rec, at, i)));
  }
  let changed = false;
  const next = messages.map((m, at): ChatMsg => {
    const views = m.views;
    if (!Array.isArray(views) || !views.length) return m;
    let rowChanged = false;
    const recs = (views as ViewRecord[]).map((rec, i): ViewRecord => {
      // A record already shed, one with nothing heavy, and one inside the window stand.
      if (keep.has(keyOf(rec, at, i)) || typeof rec.shed === 'number' || rec.data == null) return rec;
      rowChanged = true;
      return shedRecord(rec);
    });
    if (!rowChanged) return m;
    changed = true;
    return { ...m, views: recs };
  });
  return changed ? next : (messages as ChatMsg[]);
}

// A record past the window: it keeps what says what it was (its kind, phase, place and
// turn) and what it took to draw its fold line is gone with the data.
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

// A message a turn can begin at, as the save's own `trimHistory` reads one.
const beginsTurn = (m: ChatMessage): boolean => m.role === 'user' || m.role === 'bg' || m.role === 'shell';
// Where the oldest kept turn begins in a history read from a file: the save's own turn
// rule, keeping the newest `keepTurns + 1` of them. A history a live conversation tracked
// uses its own starts instead.
export function historyKeepFrom(api: readonly ChatMessage[], keepTurns: number = HEAVY_KEEP_TURNS): number {
  let blocks = 0;
  for (let i = api.length - 1; i >= 0; i--) {
    if (!beginsTurn(api[i]!)) continue;
    if (++blocks === keepTurns + 1) return i;
  }
  return 0;
}
