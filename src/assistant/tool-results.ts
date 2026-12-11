// An earlier tool call's result, by its id — what `run_command`'s `stdinFrom` pipes into
// a command, so the model can process data it already has without writing it out again
// as an argument (re-typed, a U+00A0 comes back as a plain space, and a long result
// costs its length twice).
//
// The result is the text the TOOL returned as its data — never the `OK:` tag the model
// reads it under, never `capToolResult`'s cut (./tool-result-cap.ts), never a frame the
// tool put around it for the model: a tool that frames its text returns `{ text, raw }`
// (`toolReturn`), `raw` the bare data, `null` when there is none to pipe (a failed call
// the tool answers in words). Where the host keeps it: the `role: 'tool'` message itself,
// in the model's history (`Conversation.api`, and so the session). Its content is the tagged
// result; when that is not the data plus the tag — cut, framed — the data rides beside
// it as `RAW_RESULT`, which no request carries (`apiHistory` for a later turn,
// `withAttachedImages` within one). Data past `RAW_MAX` is not kept at all, only its
// length (`RAW_OMITTED`). A result the tool neither framed nor the cap cut is its
// content without the tag, so nothing is kept twice.
//
// Pure: the caller hands in the history to search (the conversation's `api` and the turn so
// far — never the stubbed copy a request is built from), the recall items and the kept
// record (./recall-kept.ts) for the `res:` alias, and how a wire name reads as the host's.
import type { ChatMessage } from './agent.js';
import type { JournalEvent } from './journal.js';
import { contentText } from './images.js';
import { findItem, hashOf, itemId, type BulkyItem } from './recall.js';
import { TOOL_RESULT_MAX_CHARS_CEILING, wasCut, type CutRoute } from './tool-result-cap.js';
import { HEAVY_KEEP_TURNS, SHED, type ShedMark } from './conversation-types.js';

// The field on a tool message that holds the data when its content is not the data
// plus the tag; `null` — the tool said there is none.
export const RAW_RESULT = 'raw';
// The field that stands in for data over `RAW_MAX`: its length.
export const RAW_OMITTED = 'rawOmitted';
// The most data kept for piping, in characters (1 MiB) — it rides in the session.
export const RAW_MAX = 1024 * 1024;

// The route a cut result's note names. `null` is the tool saying it kept no data beside
// its text, so the note says that; data over `RAW_MAX` is not kept for piping, so the
// note says so; a `recall` result pipes only (recalling a recall loops back to the same
// cut), and so does any data past the recall ceiling (a recall of it would be cut again);
// any other result's data is the `res` item hashed on it. The route is claimed by the bare
// name `recall` — the core tool's identity — so a different tool registered under that
// bare word would take the route without the ceiling's promise.
export function cutRouteFor(tool: string, data: string | null): CutRoute {
  if (data === null) return { kind: 'no-data' };
  if (data.length > RAW_MAX) return { kind: 'omitted' };
  if (tool === 'recall') return { kind: 'pipe' };
  if (data.length > TOOL_RESULT_MAX_CHARS_CEILING) return { kind: 'pipe' };
  return { kind: 'recall', recallId: itemId('res', hashOf(data)) };
}

// What a tool's return value says: the result the model reads (`detail`, handed on to
// the image path when it carries images) and the data behind it (`whole`) — a string,
// `null` for none, or `undefined` when the return says nothing and the result is the
// data. A return is read as `{ text, raw }` only when `text` is a string and it has a
// `raw` key; any other value is left as it is.
export function toolReturn(v: unknown): { detail: unknown; whole: string | null | undefined } {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { detail: v, whole: undefined };
  const r = v as { text?: unknown; raw?: unknown; images?: unknown };
  const images = Array.isArray(r.images);
  if (typeof r.text !== 'string' || !('raw' in r)) return { detail: v, whole: images && typeof r.text === 'string' ? r.text : undefined };
  const whole = typeof r.raw === 'string' ? r.raw : null;
  if (images) { const { raw: _raw, ...rest } = r; return { detail: rest, whole }; }
  return { detail: r.text, whole };
}

// The data a tool message kept: `RAW_RESULT` when the host kept it beside the content,
// else the content under its `OK: ` tag. One definition every reader of a result's data
// uses, so an item's id, its content and what a pipe reads agree however the content was
// cut or framed. A message whose tool said there is no data (`RAW_RESULT` is `null`) or
// whose data was too large to keep (`RAW_OMITTED`) falls back to the content minus its
// tag — that copy is honestly all the host holds.
export function resultData(m: ChatMessage): string {
  const raw = m[RAW_RESULT];
  return typeof raw === 'string' ? raw : contentText(m.content).replace(/^OK: /, '');
}

// The fields a tool message carries beside its content (`sent`, the tagged and maybe cut
// result) for the data `whole`: none when the content is the data plus the tag.
export function keptRaw(sent: string, whole: string | null): Record<string, unknown> {
  if (whole === null) return { [RAW_RESULT]: null };
  if (sent === `OK: ${whole}`) return {};
  return whole.length > RAW_MAX ? { [RAW_OMITTED]: whole.length } : { [RAW_RESULT]: whole };
}

export type FoundResult = { ok: true; id: string; tool: string; text: string } | { ok: false; error: string };

// The tag a conversation's own journal lines carry where they ride another file: a task's
// lines are `{ task: <label> }`, a subagent's `{ subagent: <label> }`; a session's are
// untagged. `null` is a conversation whose lines are untagged.
export interface JournalOwn { task?: string; subagent?: string }

// The data of a call the heavy window shed, read back from the journal: the conversation's
// OWN `call` line, whose data is kept whole (./journal.ts). Provider ids repeat across
// rounds and a child's lines ride the same file tagged, so a later line of another
// conversation with the same id is never this call's data — it is skipped, and the scan
// goes on to an older line of our own. The call's tool name is the second half of its
// identity: two children named alike share a tag, and an id reused under it names their
// calls both — a line of another tool is another call, never its bytes. The data is a
// line's `raw` when the line has that key — a string is the bytes, `null` the tool saying
// it has none — and an unframed call's `result` when the line has no `raw` at all. A field
// the journal replaced with its omission note (over `JOURNAL_LINE_MAX`) is refused in
// either shape: null, never the note.
//
// The rows handed in may be a TAIL of the file (a walk cache keeps a bound,
// ./conversation-session.ts): `older` is the same journal read whole, and it is scanned
// only when the given rows hold no line of this call — a shed call older than the tail
// still pipes its bytes.
export function journalCallRaw(rows: readonly JournalEvent[], id: string, own: JournalOwn | null = null, older?: () => readonly JournalEvent[], name?: string): string | null {
  const hit = findCallRaw(rows, id, own, name);
  if (hit.found) return hit.raw;
  return older ? findCallRaw(older(), id, own, name).raw : null;
}

// Whether a journal row belongs to the conversation asking: a session takes the
// untagged rows alone, a child takes its own tag alone (`JournalOwn`). One predicate
// for every reader of the journal, so a child's rows never answer for a session.
export function rowOwned(ev: JournalEvent, own: JournalOwn | null): boolean {
  if (!own) return ev.task == null && ev.subagent == null;
  return (own.task != null && ev.task === own.task) || (own.subagent != null && ev.subagent === own.subagent);
}

// The line a call's data was read from: `found` says these rows hold the call at all (a
// call found with no data answers `raw: null`, and is not looked for in the file again).
// More than one line carrying the id, the owner and the name is a tie nothing in the rows
// can break: no line is picked and the answer is the refusal, never one of their bytes.
function findCallRaw(rows: readonly JournalEvent[], id: string, own: JournalOwn | null, name?: string): { found: boolean; raw: string | null } {
  const hits: JournalEvent[] = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const ev = rows[i]!;
    if (ev.t !== 'call' || ev.id !== id) continue;
    if (!rowOwned(ev, own)) continue;
    if (name != null && ev.name !== name) continue;
    hits.push(ev);
    if (hits.length > 1) return { found: true, raw: null };
  }
  const ev = hits[0];
  if (!ev) return { found: false, raw: null };
  const omitted = ev.omitted as Record<string, unknown> | undefined;
  const replaced = (field: 'raw' | 'result'): boolean => omitted != null && typeof omitted === 'object' && field in omitted;
  if ('raw' in ev) return { found: true, raw: typeof ev.raw === 'string' && !replaced('raw') ? ev.raw : null };
  return { found: true, raw: typeof ev.result === 'string' && !replaced('result') ? ev.result : null };
}

// The call's own id as the model reads it: one line after the result. The id rides on
// the message (`tool_call_id`), not in its text, so without this line the model cannot
// name a call again — and a plan item's `evidence` takes tool-call ids. Put on the way
// OUT (`withAttachedImages`, src/assistant/agent.ts): the stored history stays free of it.
export const callIdNote = (id: unknown): string => {
  const clean = typeof id === 'string' ? id.replace(/[[\]\n\r]/g, '') : '';
  return clean ? `[call id: ${clean}]` : '';
};
// The result of the call `ref` names: a tool call id of this conversation, or — where
// the result goes to the model as a stub — the recall item id the stub names (`res:…`,
// any unique prefix), which reads the result whose kept data is the item's. A reused id
// (a provider's ids are not unique across rounds) reads the latest result. Refused,
// naming the id: nothing by that id, a call that failed or was declined, a result with
// no data to pipe, one that is images and no text, one too large to have been kept, one
// cut before it was kept, and one the heavy window let go with no journal to read it
// back from.
//
// The data of a call the heavy window shed (./heavy-window.ts) is READ BACK from the
// journal through `journalRaw` — the `call` line keeps it whole — so the window costs the
// session nothing and a later pipe still gets the bytes it asked for. `journalRaw` reads
// one call's data from the conversation's journal by its id and the tool it ran: null when
// the journal has none to give (no journal at all, a line written without the data), and
// absent where the caller keeps no journal to read.
//
// `kept` is what the host kept of results whose message is gone (./recall-kept.ts): the
// journal's `call` rows answer a pipe after a compaction emptied the history. Each item
// keeps the data of the call it names (`callId`), so an exact call id and the item's own
// `res:` id (whole, prefix or hash) resolve the same bytes — the item's id is cut from
// their hash, its own check. More than one kept item carrying the id — one call keeping
// its `raw` and its `result` both, or a provider id reused across rounds — is a tie
// nothing here can break: refused with the candidates named, never one of their bytes
// over the other (`findCallRaw` refuses a journal tie the same way). An id nothing here
// names keeps the refusal above unchanged.
export function findToolResult(
  history: ChatMessage[],
  ref: unknown,
  { items = [], kept = [], nameOf = (n: string) => n, journalRaw }: { items?: BulkyItem[]; kept?: BulkyItem[]; nameOf?: (wire: string) => string; journalRaw?: (id: string, name: string) => string | null } = {},
): FoundResult {
  const asked = typeof ref === 'string' ? ref.trim() : '';
  if (!asked) return { ok: false, error: 'empty — give the id of an earlier tool call' };
  let id = asked;
  let at = history.findLastIndex((m) => m.role === 'tool' && m.tool_call_id === id);
  if (at < 0) {
    const alias = findItem(items.filter((i) => i.kind === 'res' && i.callId), asked);
    if (alias.ok) {
      id = alias.item.callId!;
      const hash = alias.item.hash;
      at = history.findLastIndex((m) => m.role === 'tool' && m.tool_call_id === id && typeof m.content === 'string' && hashOf(resultData(m)) === hash);
    }
  }
  if (at < 0) {
    // What the host kept answers where the message holds the call no more (./recall-kept.ts).
    // An exact call id is looked for first, as the history's own lookup above is; the IDs
    // (`res:…`, whole or prefix or bare hash) name their item directly.
    const keptRes = kept.filter((i) => i.kind === 'res' && typeof i.content === 'string' && !!i.callId);
    const byCall = keptRes.filter((i) => i.callId === asked);
    const byId = keptRes.filter((i) => i.id === asked || i.id.startsWith(asked) || i.id.slice(i.id.indexOf(':') + 1).startsWith(asked));
    const hits = byCall.length ? byCall : byId;
    if (hits.length === 1) {
      const item = hits[0]!;
      return { ok: true, id: item.callId!, tool: nameOf(item.toolName ?? 'tool'), text: item.content! };
    }
    if (hits.length > 1) {
      return { ok: false, error: `the id "${asked}" is kept as more than one result: ${hits.map((i) => i.id).join(', ')} — give the res id of the one to pipe` };
    }
  }
  if (at < 0) return { ok: false, error: `no tool call "${asked}" in this conversation — give the id of an earlier call that returned text` };
  const m = history[at]!;
  // The call's name, from the assistant message that made it — the nearest before.
  let wire = 'tool';
  for (let i = at - 1; i >= 0; i--) {
    const c = (history[i]!.tool_calls as Array<{ id?: unknown; function?: { name?: unknown } }> | undefined)?.find((x) => x?.id === id);
    if (c) { wire = String(c.function?.name ?? 'tool'); break; }
  }
  const tool = nameOf(wire);
  // A result the heavy window let go: the journal's copy pipes unchanged, and a journal
  // with none says what is missing rather than piping nothing or something else.
  const shed = m[SHED] as ShedMark | undefined;
  if (typeof shed?.raw === 'number') {
    const back = journalRaw?.(id, tool);
    if (typeof back === 'string') return { ok: true, id, tool, text: back };
    return { ok: false, error: `the data of "${asked}" (${tool}) was let go — a live conversation keeps a result's data for the turn it arrived in and ${HEAVY_KEEP_TURNS} finished ones, and the journal has none of it to read back — call ${tool} again to pipe a fresh result` };
  }
  const content = contentText(m.content);
  if (/^ERROR:/.test(content)) return { ok: false, error: `the call "${asked}" (${tool}) failed — it has no result to pipe` };
  if (/^DECLINED:/.test(content)) return { ok: false, error: `the call "${asked}" (${tool}) was declined — it has no result to pipe` };
  const omitted = m[RAW_OMITTED];
  if (typeof omitted === 'number') return { ok: false, error: `the result of "${asked}" (${tool}) is too large to pipe: ${omitted} characters, over the ${RAW_MAX} kept — ask ${tool} for less` };
  const raw = m[RAW_RESULT];
  if (raw === null) return { ok: false, error: `the call "${asked}" (${tool}) returned no data to pipe — its answer says why` };
  if (typeof raw !== 'string') {
    if (!/^OK: /.test(content)) return { ok: false, error: `the result of "${asked}" (${tool}) is not one the host kept whole` };
    if (wasCut(content)) return { ok: false, error: `the result of "${asked}" (${tool}) was kept cut, not whole — call ${tool} again and pipe that call` };
  }
  const text = typeof raw === 'string' ? raw : content.replace(/^OK: /, '');
  if (!text && Array.isArray(m.images) && m.images.length) return { ok: false, error: `the result of "${asked}" (${tool}) is images, not text` };
  return { ok: true, id, tool, text };
}
