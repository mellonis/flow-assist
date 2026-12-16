// Bulky content is sent in full once, then as a stub the model can recall.
//
// An attached screenshot, a `!command`'s 120 lines, a whole file a tool read back:
// each is useful in the turn that works with it and mostly dead weight afterwards — yet
// it stays in the model's history and rides every later request. So a BULKY ITEM (an
// image, a `!`/`!!` output, a tool result over `ai.recall.minChars`) is sent in full in
// the turn it arrives in, all its rounds, and from a later batch on as a short stub
// naming an id: `[! brew update — exit 0 · 24s · 120 lines — recall("out:7d41e0aa")]`.
// The `recall` core tool brings the item back for one turn — an image as an image.
// What the host kept answers from the kept record (./recall-kept.ts) after a compaction.
//
// An id is a hash of what the item holds, `<kind>:<first 8 hex of sha256>` — `img:` an
// image (the sha256 its ref already carries), `out:` a `!command`'s message, `res:` the
// data a tool result kept (`resultData`, ./tool-results.ts), which is the result's
// content when nothing was cut.
// So it survives /compact, /resume and deletions, identical content shares one id and
// one stored item, and `recall` takes any unique prefix.
//
// What the host KEEPS never changes shape: `Conversation.api` and the session hold the full
// content; a stub is applied on the way OUT (`applyRecall`, where the chat builds what
// it sends). Which items are stubbed is conversation state (`RecallState`, owned by the
// chat like the plan, saved with the session, reset by /clear), decided in BATCHES
// (`decideBatch`): replacing old content changes the request's prefix and costs one
// prompt-cache miss, so it happens when the context passes `ai.recall.threshold` or
// every `ai.recall.everyTurns` turns, every eligible item at once — and a stub is a
// pure function of its item, so the prefix stays byte-stable between batches.
//
// One bound sits outside the batches (`EARLY_STUB_FACTOR`): a tool result whose DATA is
// at or over twice `ai.toolResultMaxChars` is stubbed where it stands — its own call's
// turn keeps its result as sent, and every request after that carries the stub. A result
// this size is the density that made one bad round expensive; the stub is still a pure
// function of its item, so nothing reshuffles after it. The rest keep the batched life
// above.
//
// Pure: no I/O. An image's bytes come through the `resolveImage` a caller hands in.
import crypto from 'node:crypto';
import type { ChatMessage } from './agent.js';
import { contentText, type ImageRef, type ResolvedImage } from './images.js';
import { RUN_MARK, runMark } from './shell.js';
import { formatDuration } from './duration.js';
import { SKILL_TOOL } from './skill-file.js';
import { toolResultCapFromConfig, wasCut } from './tool-result-cap.js';

// ─── Config ───────────────────────────────────────────────────────────────────
// `ai.recall`: on by default. `threshold` is the share of the window in use past which
// the next turn's end stubs every eligible item; `everyTurns` batches on a clock as well
// (0 — the threshold alone); `minChars` is what makes a tool result bulky — an image
// and a `!command`'s output always are.
export const RECALL_DEFAULTS = { enabled: true, threshold: 0.5, minChars: 4096, everyTurns: 10 };
export interface RecallLimits { enabled: boolean; threshold: number; minChars: number; everyTurns: number }
export function recallLimits(ai: unknown): RecallLimits {
  const c = ((ai as { recall?: unknown } | undefined)?.recall ?? {}) as Record<string, unknown>;
  const posInt = (v: unknown, d: number) => (Number.isInteger(v) && (v as number) > 0 ? (v as number) : d);
  const count = (v: unknown, d: number) => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : d);
  const ratio = (v: unknown, d: number) => (typeof v === 'number' && v > 0 && v <= 1 ? v : d);
  return {
    enabled: c.enabled !== false,
    threshold: ratio(c.threshold, RECALL_DEFAULTS.threshold),
    minChars: posInt(c.minChars, RECALL_DEFAULTS.minChars),
    everyTurns: count(c.everyTurns, RECALL_DEFAULTS.everyTurns),
  };
}

// The hard bound on a tool result, as on the config: at or over `ai.toolResultMaxChars`
// × EARLY_STUB_FACTOR of DATA (`resultData`, ./tool-results.ts) a result is stubbed where
// it stands (`isStubbed`), a batch has no say in it. The factor is small and the bound is
// HIGH on purpose: a result whose data is this large is read whole only by a recall, and
// leaving its message in place until a batch is the density that made one bad round
// expensive. A result under the bound keeps the batched life below, whole in the turn it
// works in.
export const EARLY_STUB_FACTOR = 2;
export function earlyStubBound(ai: unknown): number {
  return toolResultCapFromConfig(ai) * EARLY_STUB_FACTOR;
}

// Whether an item goes out as a stub: a batch said so, or the item is a tool result over
// the hard bound. One predicate for every count and every apply, so /context never
// disagrees with what the request carries.
export function isStubbed(item: BulkyItem, stubbed: ReadonlySet<string>, ai?: unknown): boolean {
  return stubbed.has(item.id) || (item.kind === 'res' && item.chars >= earlyStubBound(ai));
}

// ─── Items and their ids ──────────────────────────────────────────────────────
export type BulkyKind = 'img' | 'out' | 'res';
export interface BulkyItem {
  id: string; // `<kind>:<8 hex>`
  hash: string; // the whole sha256 the id is cut from — a `res` item's DATA hash
  kind: BulkyKind;
  stub: string; // what is sent in the item's place — a pure function of the item
  chars: number;
  lines: number;
  content?: string; // `out` / `res`: the text `recall` returns — a result's kept data
  contentHash?: string; // `res`: the hash of the message's CONTENT, what `applyRecall` matches
  contentChars?: number; // `res`: that content's length — the prefilter before hashing
  ref?: ImageRef; // `img`: what `recall` sends again as an image
  callId?: string; // `res`: the call whose result it is — its first, when several share the content
  toolName?: string; // `res`: the tool's wire name — what a kept item's pipe names its source (the journal row's)
}

// What a `!command`'s message carries beside its text (`ShellMeta` on the `shell`
// message in the model's history), so its stub can name the command and how it ended.
// `interactive` is the person's `!!command`, so its stub's mark matches the screen's.
export interface ShellMeta { command: string; outcome: string; ms: number; lines: number; interactive?: boolean }

export const hashOf = (text: string): string => crypto.createHash('sha256').update(text).digest('hex');
export const itemId = (kind: BulkyKind, hash: string): string => `${kind}:${hash.slice(0, 8)}`;
const RECALL_CALL = (id: string) => `recall("${id}")`;
export const countLines = (text: string): number => (text ? text.split('\n').length : 0);
// The head a recall's own result starts with (`recallResult`), read back by the stub
// of that result so it points at the item recalled rather than offering a second id.
const RECALLED_HEAD = /^(?:OK: )?\[recalled ((?:img|out|res):[0-9a-f]{8}) — /;

export function imageStub(ref: ImageRef): string {
  const size = ref.width && ref.height ? ` · ${ref.width}×${ref.height}` : '';
  return `[image ${ref.name}${size} — ${RECALL_CALL(itemId('img', ref.sha256))}]`;
}

// Without the meta (a session saved before it was kept) the command and its mark are
// read off the text's own first line — `$ ` in a session saved by an older build,
// else `!`/`‼` — and the count is the message's.
export function shellStub(id: string, meta: ShellMeta | null, content: string): string {
  if (meta) return `[${runMark(meta.interactive)} ${meta.command} — ${meta.outcome} · ${formatDuration(meta.ms)} · ${meta.lines} lines — ${RECALL_CALL(id)}]`;
  const line = /^([$!‼]) (.+)$/m.exec(content);
  const mark = runMark(line?.[1] === RUN_MARK.interactive);
  return `[${mark} ${line?.[2] ?? '…'} — ${countLines(content)} lines — ${RECALL_CALL(id)}]`;
}

// The first string argument of the call, on one line and short — what names a
// `read_file` in its stub. Deterministic: the same call, the same words.
function firstArg(args: unknown): string {
  if (typeof args !== 'string' || !args) return '';
  try {
    const parsed = JSON.parse(args) as Record<string, unknown>;
    const v = Object.values(parsed ?? {}).find((x) => typeof x === 'string' && (x as string).trim());
    const s = String(v ?? '').replace(/\s+/g, ' ').trim();
    return s.length > 60 ? `${s.slice(0, 59)}…` : s;
  } catch {
    return '';
  }
}

// What a tool result is sent as once stubbed: the tool and its first argument, the
// line count and the id. A recall's own result points at the item it recalled.
export function resultStub(id: string, content: string, call: { name: string; args: unknown } | null): string {
  const lines = countLines(content);
  const recalled = RECALLED_HEAD.exec(content)?.[1];
  if (recalled) return `[recalled ${recalled} — ${lines} lines — ${RECALL_CALL(recalled)}]`;
  const what = call ? `${call.name}${firstArg(call.args) ? ` ${firstArg(call.args)}` : ''}` : 'tool result';
  return `[${what} — ${lines} lines — ${RECALL_CALL(id)}]`;
}

function shellMetaOf(v: unknown): ShellMeta | null {
  const m = v as Partial<ShellMeta> | null;
  if (!m || typeof m !== 'object' || typeof m.command !== 'string') return null;
  return { command: m.command, outcome: typeof m.outcome === 'string' ? m.outcome : '?', ms: Number(m.ms) || 0, lines: Number.isInteger(m.lines) ? (m.lines as number) : 0, ...(m.interactive === true ? { interactive: true } : {}) };
}

// Every bulky item the model's history (`Conversation.api`, the host's own shape — a `!command`
// is still role `shell` there) holds, in order of first appearance: an image and an
// output once per id, a result once per message shape of its data (the same data in a
// whole result and a cut copy is two items, one stub for each message). A
// tool result is bulky at or over `minChars` of its data, read by `dataOf` (`resultData` in
// ./tool-results.ts — the caller supplies it, so this module never imports that one);
// an image — the person's, or one a tool returned beside its result — and a `!command`'s
// output always are.
export function bulkyItems(api: ChatMessage[], minChars: number, dataOf: (m: ChatMessage) => string): BulkyItem[] {
  const out = new Map<string, BulkyItem>();
  // The key is the item's identity: an image or an output is unique by its id, a result
  // keeps one item per message shape of the same data (`contentHash`) so each message
  // gets its own stub.
  const add = (key: string, item: BulkyItem) => { if (!out.has(key)) out.set(key, item); };
  // A result's call, by id — the assistant message just before names the tool.
  const calls = new Map<string, { name: string; args: unknown }>();
  for (const m of api) {
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (const c of m.tool_calls as Array<{ id?: unknown; function?: { name?: unknown; arguments?: unknown } }>) {
        if (c?.id != null) calls.set(String(c.id), { name: String(c.function?.name ?? 'tool'), args: c.function?.arguments });
      }
    }
    if ((m.role === 'user' || m.role === 'tool') && Array.isArray(m.images)) {
      for (const ref of m.images as ImageRef[]) {
        if (!ref || typeof ref.sha256 !== 'string') continue;
        const id = itemId('img', ref.sha256);
        add(id, { id, hash: ref.sha256, kind: 'img', stub: imageStub(ref), chars: 0, lines: 0, ref });
      }
      if (m.role === 'user') continue;
    }
    if (m.role === 'shell' && typeof m.content === 'string' && m.content) {
      const hash = hashOf(m.content);
      const id = itemId('out', hash);
      add(id, { id, hash, kind: 'out', stub: shellStub(id, shellMetaOf(m.shell), m.content), chars: m.content.length, lines: countLines(m.content), content: m.content });
      continue;
    }
    // A loaded skill is never bulky: the model is told to follow it for the whole task.
    if (m.role === 'tool' && typeof m.content === 'string' && calls.get(String(m.tool_call_id))?.name !== SKILL_TOOL) {
      const data = dataOf(m);
      if (data.length >= minChars) {
        const hash = hashOf(data);
        const id = itemId('res', hash);
        const contentHash = hashOf(m.content);
        add(`${id}\u0000${contentHash}`, { id, hash, kind: 'res', stub: resultStub(id, data, calls.get(String(m.tool_call_id)) ?? null), chars: data.length, lines: countLines(data), content: data, contentHash, contentChars: m.content.length, ...(typeof m.tool_call_id === 'string' ? { callId: m.tool_call_id } : {}) });
      }
    }
  }
  return [...out.values()];
}

// ─── The batch decision — conversation state ──────────────────────────────────
export interface RecallState {
  stubbed: Set<string>; // the ids sent as stubs from now on
  recalled: Set<string>; // the ids `recall` brought back in the current turn — the /context line
  turns: number; // turns since the last batch
}

export function createRecallState(saved?: { stubbed?: unknown; turns?: unknown } | null): RecallState {
  const ids = Array.isArray(saved?.stubbed) ? saved!.stubbed.filter((v): v is string => typeof v === 'string') : [];
  const turns = Number.isInteger(saved?.turns) && (saved!.turns as number) >= 0 ? (saved!.turns as number) : 0;
  return { stubbed: new Set(ids), recalled: new Set(), turns };
}
export function saveRecallState(s: RecallState): { stubbed: string[]; turns: number } {
  return { stubbed: [...s.stubbed], turns: s.turns };
}

// At the end of a turn: the stubbed set grows by every eligible item at once when the
// context is past the threshold or the turn clock is due — and not otherwise, so the
// request's prefix changes at a batch and never between two. Returns whether it did
// change (then the caller saves). A batch that is due finds nothing new leaves the set,
// and so the prefix, as it was — a result over the hard bound is stubbed already
// (`isStubbed`) and is not a change.
export function decideBatch(state: RecallState, items: BulkyItem[], ratio: number, limits: RecallLimits, ai?: unknown): boolean {
  if (!limits.enabled) return false;
  state.turns += 1;
  const due = ratio >= limits.threshold || (limits.everyTurns > 0 && state.turns >= limits.everyTurns);
  if (!due) return false;
  state.turns = 0;
  let changed = false;
  for (const item of items) {
    if (isStubbed(item, state.stubbed, ai)) continue;
    state.stubbed.add(item.id);
    changed = true;
  }
  return changed;
}

// ─── Applying the stubs on the way out ────────────────────────────────────────
// `messages` is what `apiHistory` gave — a `!command` is a user message there, a tool
// result a tool message — and comes back with every stubbed item replaced: an image
// taken off its message (the person's, or a tool result's) and named in its text, an
// output or a result replaced by its stub. What is stubbed is the state's say and the
// hard bound (`isStubbed`) — the bound alone stubs with an empty set. A `res` item is
// matched by the hash and length of the message's CONTENT (`contentHash`/`contentChars`),
// never by its data: the request's history (`apiHistory`) carries no `raw`, so the data
// hash names the item but cannot find its message. An output is matched by its content
// the same way. The prefilter keeps a hash for every message off every render. A tool
// result that is both bulky text and carries images takes both: its stub, with the
// images' stubs after it. Messages not touched are the same objects.
export function applyRecall(messages: ChatMessage[], items: BulkyItem[], stubbed: ReadonlySet<string>, ai?: unknown): ChatMessage[] {
  const byImage = new Map<string, BulkyItem>();
  const byContent = new Map<string, BulkyItem>();
  const byOutput = new Map<string, BulkyItem>();
  const contentLengths = new Set<number>();
  const outputLengths = new Set<number>();
  for (const item of items) {
    if (!isStubbed(item, stubbed, ai)) continue;
    if (item.kind === 'img') byImage.set(item.hash, item);
    else if (item.kind === 'res') { byContent.set(item.contentHash ?? item.hash, item); contentLengths.add(item.contentChars ?? item.chars); }
    else { byOutput.set(item.hash, item); outputLengths.add(item.chars); }
  }
  if (!byImage.size && !byContent.size && !byOutput.size) return messages;
  return messages.map((m) => {
    let out = m;
    if (m.role === 'tool' && typeof m.content === 'string' && contentLengths.has(m.content.length)) {
      const item = byContent.get(hashOf(m.content));
      if (item) out = { ...m, content: item.stub };
    }
    if (m.role === 'user' && typeof m.content === 'string' && outputLengths.has(m.content.length)) {
      const item = byOutput.get(hashOf(m.content));
      if (item) out = { ...m, content: item.stub };
    }
    if ((m.role === 'user' || m.role === 'tool') && Array.isArray(m.images) && m.images.length && byImage.size) {
      const kept: ImageRef[] = [];
      const stubs: string[] = [];
      for (const ref of m.images) {
        const item = byImage.get(ref.sha256);
        if (item) stubs.push(item.stub); else kept.push(ref);
      }
      if (!stubs.length) return out;
      const { images: _images, ...rest } = out;
      const text = contentText(out.content);
      return { ...rest, content: `${text}${text ? '\n' : ''}${stubs.join('\n')}`, ...(kept.length ? { images: kept } : {}) };
    }
    return out;
  });
}

// ─── The `recall` tool's half ─────────────────────────────────────────────────
// What the chat hands the tool as `ctx.recall`: the conversation's items, how to read
// an attached image's bytes again, and where to count a recall for the /context line.
export interface RecallSource {
  items(): BulkyItem[];
  // What the host kept of what the history no longer holds (./recall-kept.ts): beside the
  // live items in every lookup, after them — a live item wins a shared id.
  kept?(): BulkyItem[];
  resolveImage?: (ref: ImageRef) => ResolvedImage;
  onRecalled?: (id: string) => void;
}

export type Found = { ok: true; item: BulkyItem } | { ok: false; error: string };

// The id as the model wrote it: whole, any unique prefix, or the hash alone (the kind
// before the colon is what a person reads; the model may drop it). Ambiguous — the
// candidates, each with its stub, so the next call can be exact.
export function findItem(items: BulkyItem[], query: string): Found {
  const q = String(query ?? '').trim();
  if (!q) return { ok: false, error: 'id is required — the id a stub names, e.g. recall("out:7d41e0aa"); a unique prefix is enough' };
  const exact = items.find((i) => i.id === q);
  if (exact) return { ok: true, item: exact };
  const hits = items.filter((i) => i.id.startsWith(q) || i.id.slice(i.id.indexOf(':') + 1).startsWith(q));
  // Ambiguity counts distinct ids, never item rows: two items of one id are one answer.
  const byId = new Map<string, BulkyItem>();
  for (const i of hits) if (!byId.has(i.id)) byId.set(i.id, i);
  const found = [...byId.values()];
  if (found.length === 1) return { ok: true, item: found[0]! };
  if (found.length > 1) return { ok: false, error: `"${q}" matches more than one item: ${found.map((i) => `${i.id} ${i.stub.replace(/ — recall\("[^"]*"\)\]$/, ']')}`).join('; ')} — give more of the id` };
  return { ok: false, error: `nothing matches "${q}" — an item that was stubbed names its id in its stub, e.g. recall("out:7d41e0aa"); what the host kept comes back even after /compact, so this id is of content the host never kept or has let go` };
}

export type Recalled = { ok: true; text: string; image?: { ref: ImageRef; url: string } } | { ok: false; error: string };

// What the tool answers with: text whole under a header naming the item, or — for an
// image — a sentence and the image itself, resolved by the caller (the chat reads the
// file again and checks its hash) to go beside the result as an image part.
export function recallResult(item: BulkyItem, deps: { resolveImage?: (ref: ImageRef) => ResolvedImage }): Recalled {
  if (item.kind !== 'img') {
    // The content is a cut copy when the host kept no whole data beside it: say so in the
    // header, so the plain `[recalled …]` line never reads as whole-ness.
    const cut = wasCut(item.content ?? '') ? ' — a cut copy; its note says what is missing' : '';
    return { ok: true, text: `[recalled ${item.id} — ${item.lines} lines${cut}]\n${item.content ?? ''}` };
  }
  const ref = item.ref!;
  if (!deps.resolveImage) return { ok: false, error: 'no image can be sent from here' };
  const r = deps.resolveImage(ref);
  if (!r.ok) {
    const why = r.why === 'missing' ? `is no longer at ${ref.path}` : r.why === 'changed' ? 'has changed on disk since it was attached' : r.why === 'model' ? 'is not sent — the model takes no images' : '';
    return { ok: false, error: r.why === 'off' ? 'images are off on this machine (ai.images.enabled is false)' : `the image ${ref.name} ${why}` };
  }
  const size = ref.width && ref.height ? ` · ${ref.width}×${ref.height}` : '';
  return { ok: true, text: `[recalled ${item.id} — ${ref.name}${size} — sent as an image beside this result, for this turn]`, image: { ref, url: r.url } };
}

// ─── The /context line ────────────────────────────────────────────────────────
export function recallLine(stubbed: number, recalled: number): string {
  if (!stubbed && !recalled) return '';
  const s = stubbed ? `${stubbed} item${stubbed === 1 ? '' : 's'} stubbed` : 'nothing stubbed';
  const r = recalled ? `${recalled} recalled this turn` : 'none recalled this turn';
  return `recall: ${s} · ${r}`;
}
