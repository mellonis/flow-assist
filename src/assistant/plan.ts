// The assistant's task plan — the checkbox list the `todo` tool edits and the chat
// draws as `▾ plan`, in the plan's own order.
//
// A plan belongs to a CONVERSATION, never to the process: module-level state would
// let `/clear` start a new conversation under the old plan, a
// background task write into the plan of the chat that started it, and
// one test's plan bleed into the next test's. `createPlan()` makes one; whoever owns the
// conversation holds it and hands it to the tool through the tool context
// (`ctx.plan`). In-memory only — it is a scratchpad for the turn at hand, not the
// cross-session `memory` file.
import { checkboxMarker } from '@flowtty/react';
import type { ReceiptResolver } from './receipts.js';

// The three states a plan item carries, in the order the plan draws and steps through
// them. The wire's plan item names the same three, and `engine-wire.test.ts` keeps the two
// vocabularies equal.
export const TODO_STATUSES = ['pending', 'in_progress', 'done'] as const;
export type TodoStatus = (typeof TODO_STATUSES)[number];
export interface TodoItem {
  // A stable handle the plan gives an item when it is created: `t1`, `t2`, … in the
  // order of creation, never reused within the plan and started again by a new one.
  // It is what the model names an item by — never a place on the screen, which moves.
  id: string;
  text: string;
  status: TodoStatus;
  // The refs a claim of `done` stands on — the ids of tool calls the journal recorded
  // (./receipts.ts) — set on the item as it is marked done and kept by the snapshot and
  // by `load` (a restart must not lose what a claim stands on). An item already `done`
  // claims nothing new and keeps the refs it has; nothing not `done` carries any.
  evidence?: string[];
  // The design line the item implements, as the `todo` tool named it — a short reference,
  // not the line itself. Absent means `<no source>` (the explicit marker is never stored)
  // or a legacy item. Kept by the snapshot and by `load`, like `evidence`.
  source?: string;
}

// An unassigned promise: a design source that an item carried and the plan no longer
// does — the item left without being done, or moved off the source while no other item
// took it. `text` is the item's text as it last carried the source. `decision` closes
// the record (the reason the source needs no task): a closed record stays as the audit
// trail and is not listed; a source that reappears after a decision is a new record.
export interface PromiseItem {
  source: string;
  text: string;
  decision?: string;
}

export interface Plan {
  // A defensive copy for a renderer: nothing outside mutates the plan's items.
  snapshot(): TodoItem[];
  // Every promise record — open and closed — in insertion order; a copy, so nothing
  // outside mutates the inventory.
  promises(): PromiseItem[];
  // The open records only — what a renderer lists. A decision closes a record; this is
  // the one place that decides what "open" means (no `decision`).
  openPromises(): PromiseItem[];
  // Empties the plan; ids start again from t1 (a fresh plan has no stale ids). The
  // promise inventory is not the plan's items and stays.
  reset(): void;
  // Puts back a plan saved with a session (a restart must not lose it). A saved plan
  // may carry numeric ids: `5` reads as `t5`. `promised` is the inventory saved beside
  // it, open and closed records alike.
  load(items: { id: number | string; text: string; status: string; evidence?: string[]; source?: string }[], promised?: PromiseItem[]): void;
  // The `todo` tool. Returns the text the model reads; calls `notify` after a change.
  // `receipts` answers whether a reference backs a claim (./receipts.ts) and is required
  // for any claim of `done` — without it, `done` is refused.
  exec(args: Record<string, unknown>, notify?: () => void, receipts?: ReceiptResolver): string;
}

// The plan's markers are flowtty's checkbox glyphs (`checkboxMarker`, frame `none`):
// pending is an empty box, done a checked one, in progress the partial box — some of
// the item is done. The screen and the text the model reads use the same three.
const checkboxState = (s: TodoStatus) => (s === 'done' ? true : s === 'in_progress' ? 'mixed' as const : false);
export const todoMarker = (s: TodoStatus): { text: string; color?: string } => checkboxMarker(checkboxState(s), 'none');
export const todoGlyph = (s: TodoStatus) => todoMarker(s).text;
const todoWord = (s: TodoStatus) => (s === 'done' ? 'done' : s === 'in_progress' ? 'in progress' : 'pending');

// One item as the model reads it: marker, id, text, state in words, and the source it
// answers to when it names one (`<no source>` is the absence of the suffix).
const describeItem = (t: TodoItem) => `${todoGlyph(t.status)} ${t.id} · ${t.text} (${todoWord(t.status)})${t.source ? ` [← ${t.source}]` : ''}`;

// The whole plan as the model reads it — the `todo` tool's `list` and the system
// prompt's plan block alike: every item, in the plan's own order, by its id. Grouping
// by state would show the items in an order the person does not see.
export function describePlan(items: readonly TodoItem[]): string {
  return items.map(describeItem).join('\n');
}

// What a tool round carries when the turn is working and the plan does not say on
// what: items are pending and none is in progress. `null` when the plan has nothing
// to mark (empty, one already in progress, or every item done).
export function planReminder(plan: Plan): string | null {
  const items = plan.snapshot();
  if (!items.some((t) => t.status === 'pending') || items.some((t) => t.status === 'in_progress')) return null;
  return PLAN_REMINDER;
}
export const PLAN_REMINDER = 'Plan: no item is in progress. Mark the one you are working on now with todo start (by its id or text), and complete it when it is done.';

// Normalizes a status string from the `todo` tool (and engines that say
// "completed" like Claude Code's TodoWrite) into the trio the model uses.
function normalizeTodoStatus(v: unknown): TodoStatus {
  const s = String(v ?? '').trim().toLowerCase();
  if (s === 'done' || s === 'completed' || s === 'complete') return 'done';
  if (s === 'in_progress' || s === 'in-progress' || s === 'inprogress' || s === 'working' || s === 'running') return 'in_progress';
  return 'pending';
}

// An id as the model or a saved session gives it: `t3`, or a bare `3` / `"3"` (a
// saved plan's numeric id, a model that names one by its number). `null` for anything
// else.
function normalizeId(v: unknown): string | null {
  if (typeof v === 'number') return Number.isInteger(v) && v > 0 ? `t${v}` : null;
  const s = String(v ?? '').trim().toLowerCase();
  const m = /^t?(\d+)$/.exec(s);
  return m && Number(m[1]) > 0 ? `t${Number(m[1])}` : null;
}
const idNumber = (id: string) => Number(id.slice(1));

// The refs a call names as `evidence` — the ids of the tool calls that finished the
// work. A list of them (or one id on its own); blanks name nothing.
function normalizeEvidence(v: unknown): string[] {
  const one = (s: unknown) => (typeof s === 'string' ? s.trim() : '');
  return (Array.isArray(v) ? v.map(one) : [one(v)]).filter(Boolean);
}

// The literal marker a `todo` entry names when an item does not come from the design.
// Case-insensitive on read, and never stored: an item with it carries no `source`.
const NO_SOURCE = '<no source>';
// A source is the design line in a few words, not a paragraph.
const SOURCE_CLAMP = 120;

// A source as an entry or a saved session gives it: trimmed, with the explicit marker
// and an absent/empty value both reading as no source. Missing-value and length
// refusals belong to the call (`exec`), not here.
export function normalizeSource(raw: unknown): string | undefined {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s || s.toLowerCase() === NO_SOURCE) return undefined;
  return s;
}

// What a claim of `done` stands on once checked: the refs to keep on the item, or why
// it is refused. Tagged like `ReceiptStatus` (./receipts.ts) — the call sites branch on
// `ok`, and no cast names a shape.
type DoneClaim = { ok: true; refs: string[] | undefined } | { ok: false; error: string };

// A source as an entry names it: the value to store (`undefined` for the explicit
// marker), or why the entry is refused. Tagged like `DoneClaim` above.
type NamedSource = { ok: true; source?: string } | { ok: false; error: string };

export function createPlan(): Plan {
  let items: TodoItem[] = [];
  let promises: PromiseItem[] = [];
  let nextId = 1;
  const newId = () => `t${nextId++}`;

  const render = (): string => (items.length ? describePlan(items) : 'Plan is empty — add items with todo action=add.');

  // A source is the same source ignoring case, as a target is the same text ignoring
  // case: a re-cased reference claims or releases the record it names.
  const sameSource = (a: string, b: string | undefined): boolean => !!b && (a === b || a.toLowerCase() === b.toLowerCase());
  // A source another live item still carries is not unassigned: the inventory is only
  // the design lines no task answers to.
  const carried = (source: string, live: readonly TodoItem[]): boolean =>
    live.some((t) => !!t.source && sameSource(source, t.source));
  const openPromises = (): PromiseItem[] => promises.filter((p) => !p.decision);

  // The visible inventory — the open records, in insertion order, each by the source
  // that is carried by no item and the text the item last had. A closed record is the
  // audit trail and is not listed.
  const promiseList = (): string => {
    const open = openPromises();
    if (!open.length) return 'No unassigned promises.';
    return `Unassigned promises:\n${open.map((p) => `◇ ${p.source} — ${p.text}`).join('\n')}`;
  };

  // A source that leaves the plan without being done becomes an open record. One record
  // per source: a second item sharing it replaces the first, so two items sharing a
  // source leave one promise. A closed record of the source is history and stays.
  const releasePromise = (source: string, text: string): void => {
    const at = promises.findIndex((p) => !p.decision && sameSource(p.source, source));
    const record: PromiseItem = { source, text };
    if (at === -1) promises.push(record);
    else promises[at] = record;
  };

  // An item that carries a source again claims its open record: the promise belongs to
  // the plan, not the inventory. A closed record is a decision already made and stays.
  const claimPromise = (source: string | undefined): void => {
    if (!source) return;
    promises = promises.filter((p) => p.decision || !sameSource(p.source, source));
  };

  // A claim of `done` is a claim about finished work, and it carries its evidence: the
  // refs to tool calls the journal recorded with their results, each checked through the
  // call's `receipts` (./receipts.ts) — named by the call, and never assumed. Refused with
  // the plan rendered after the message and nothing changed: no refs named, no resolver
  // to hold them against (a caller with no conversation's journal), or a ref no recorded
  // call answers. An item already `done` claims nothing new — named no refs, it keeps the
  // refs its own claim stands on.
  const evidenceFor = (prev: TodoItem | undefined, named: string[], receipts: ReceiptResolver | undefined): DoneClaim => {
    if (!named.length && prev?.status === 'done') return { ok: true, refs: prev.evidence };
    if (!named.length) return { ok: false, error: `Plan item cannot be marked done without evidence — name the tool call that finished it.\n${render()}` };
    // Refs were named and there is nothing to resolve them against — a caller with no
    // conversation's journal. The message says that, not that the claim named nothing.
    if (!receipts) return { ok: false, error: `Plan item cannot be marked done: evidence was named but no conversation journal is reachable to resolve it against.\n${render()}` };
    for (const ref of named) {
      const hit = receipts(ref);
      if (!hit.ok) return { ok: false, error: `Plan item cannot be marked done: ${hit.error}.\n${render()}` };
    }
    return { ok: true, refs: named };
  };

  // A source as an entry names it: the value to store (`undefined` for the explicit
  // marker), or the refusal. Leaving it out is refused — a silent default would let a
  // rewrite erase the link without saying so — and the marker is the only way to say
  // "not from the design". Checked before a single item changes; a batch is all-or-nothing.
  const sourceFor = (raw: unknown): NamedSource => {
    if (typeof raw !== 'string' || !raw.trim()) {
      return { ok: false, error: `Plan items name their source — the design line each item implements, or <no source>.\n${render()}` };
    }
    const source = normalizeSource(raw);
    if (source && source.length > SOURCE_CLAMP) {
      return { ok: false, error: `Plan item source is too long — name the design line in a few words.\n${render()}` };
    }
    return { ok: true, source };
  };

  // Which item a mutating action targets: by `id` when one is given, else by `text` —
  // exactly, then ignoring case. Never by a fragment: "33" must not find "item 32 and
  // 33", and a number the model read somewhere is not an item.
  const resolve = (args: Record<string, unknown>): { idx: number } | { error: string } => {
    if (args.id != null && args.id !== '') {
      const id = normalizeId(args.id);
      const idx = id ? items.findIndex((t) => t.id === id) : -1;
      return idx === -1 ? { error: `Plan item ${String(args.id)} not found.\n${render()}` } : { idx };
    }
    const text = String(args.text ?? '').trim();
    if (!text) return { error: 'id or text is required — which plan item.' };
    let idx = items.findIndex((t) => t.text.trim() === text);
    if (idx === -1) idx = items.findIndex((t) => t.text.trim().toLowerCase() === text.toLowerCase());
    return idx === -1 ? { error: `Plan item "${text}" not found.\n${render()}` } : { idx };
  };

  const reset = () => { items = []; nextId = 1; };

  return {
    snapshot: () => items.map((t) => ({ ...t, ...(t.evidence ? { evidence: [...t.evidence] } : {}) })),
    promises: () => promises.map((p) => ({ ...p })),
    openPromises: () => openPromises().map((p) => ({ ...p })),
    reset,
    load(saved, promised) {
      items = [];
      promises = [];
      for (const t of Array.isArray(saved) ? saved : []) {
        const id = t ? normalizeId(t.id) : null;
        if (!id || typeof t.text !== 'string' || items.some((x) => x.id === id)) continue;
        const item: TodoItem = { id, text: t.text, status: normalizeTodoStatus(t.status) };
        // A source travels with the item it names, and an explicit marker loads as none
        // (a legacy item has no key at all).
        const source = normalizeSource(t.source);
        if (source) item.source = source;
        // A claim's evidence travels with the claim: an item that is `done` keeps the
        // refs it stands on across a restart and claims nothing new at its load.
        const refs = normalizeEvidence(t.evidence);
        if (refs.length && item.status === 'done') item.evidence = [...refs];
        items.push(item);
      }
      // The inventory rides the session beside the plan: open records and the closed
      // ones with their decisions, in the order they were saved. One record per source:
      // a crafted save's duplicates load first-come, the rest are dropped.
      for (const p of Array.isArray(promised) ? promised : []) {
        if (!p || typeof p !== 'object') continue;
        const source = normalizeSource(p.source);
        const text = typeof p.text === 'string' ? p.text.trim() : '';
        if (!source || !text || promises.some((x) => sameSource(x.source, source))) continue;
        const decision = typeof p.decision === 'string' && p.decision.trim() ? p.decision.trim() : undefined;
        promises.push(decision ? { source, text, decision } : { source, text });
      }
      nextId = items.reduce((m, t) => Math.max(m, idNumber(t.id)), 0) + 1;
    },
    exec(args, notify, receipts) {
      const action = String(args.action ?? '').trim();
      if (action === 'list') return openPromises().length ? `${render()}\n${promiseList()}` : render();
      if (action === 'set') {
        // Full-replace (like TodoWrite): the model passes the ENTIRE desired list and
        // the plan is rewritten wholesale. An item whose text is already in the plan
        // (ignoring case) keeps its id; a new text gets the next id. A list that keeps
        // no item is a NEW plan and its ids start from t1. An EMPTY list is a valid plan — "nothing
        // left": the same as `clear`, so a finished task leaves no stale `▾ plan`.
        const arr = Array.isArray(args.todos) ? (args.todos as Array<Record<string, unknown>>) : [];
        const wanted = arr
          .map((raw) => ({ text: String(raw?.text ?? '').trim(), status: normalizeTodoStatus(raw?.status), evidence: normalizeEvidence(raw?.evidence), sourceRaw: raw?.source }))
          .filter((t) => t.text);
        // Every entry names its source before a single item is built: a missing or too
        // long one refuses the whole call and the plan keeps the shape it had.
        const sources: (string | undefined)[] = [];
        for (const t of wanted) {
          const named = sourceFor(t.sourceRaw);
          if (!named.ok) return named.error;
          sources.push(named.source);
        }
        // Matched as `resolve` matches text: exactly first, then ignoring case — a
        // re-cased item is the same item.
        const left = [...items];
        const keep = (text: string): TodoItem | undefined => {
          let at = left.findIndex((t) => t.text === text);
          if (at === -1) at = left.findIndex((t) => t.text.toLowerCase() === text.toLowerCase());
          return at === -1 ? undefined : left.splice(at, 1)[0];
        };
        const kept = wanted.map((t) => keep(t.text));
        // Every claim of `done` is checked before a single item is built: one bad
        // reference refuses the whole call and the plan keeps the shape it had.
        const claims: DoneClaim[] = wanted.map((t, i) => (t.status === 'done' ? evidenceFor(kept[i], t.evidence, receipts) : { ok: true, refs: undefined }));
        for (const claim of claims) if (!claim.ok) return claim.error;
        if (kept.every((k) => k === undefined)) nextId = 1;
        const next: TodoItem[] = [];
        for (const [i, t] of wanted.entries()) {
          const prev = kept[i];
          const item: TodoItem = { id: prev?.id ?? newId(), text: t.text, status: t.status };
          const source = sources[i];
          if (source) item.source = source;
          if (t.status === 'done') {
            const refs = claims[i]!.ok ? claims[i]!.refs : undefined;
            if (refs?.length) item.evidence = [...refs];
          }
          next.push(item);
        }
        items = next;
        // The sources the old plan carried and the new one does not: a dropped item's
        // source becomes an open promise when no new item carries it, and an item moved
        // off a source releases it on the same condition. A source the new plan carries
        // is claimed below.
        for (const gone of left) {
          if (gone.status !== 'done' && gone.source && !carried(gone.source, next)) releasePromise(gone.source, gone.text);
        }
        for (const [i, prev] of kept.entries()) {
          if (!prev?.source || sameSource(prev.source, next[i]!.source)) continue;
          if (!carried(prev.source, next)) releasePromise(prev.source, prev.text);
        }
        for (const item of next) claimPromise(item.source);
        if (!next.length) nextId = 1;
        notify?.();
        if (!next.length) return 'Plan cleared.';
        return `Plan set to ${next.length} items:\n${render()}`;
      }
      if (action === 'add') {
        // A whole batch may be added in ONE call (`items` — each `{ text, source }`), so
        // the model lays out a 20-item plan as one `todo add` rather than 20 parallel
        // calls. Falls back to a single `text` with a top-level `source`. A plain-string
        // entry is refused: every item names its source, never a silent default. The
        // result is the whole plan, so the model sees the new items' ids and where they
        // stand.
        const entries: { text: string; sourceRaw: unknown }[] = [];
        if (Array.isArray(args.items)) {
          for (const raw of args.items as unknown[]) {
            // Text first, then source: an entry that names no item is answered for the
            // missing text, not with the rule about an item's source.
            const entry = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : undefined;
            const text = String(entry ? entry.text ?? '' : raw ?? '').trim();
            if (!text) return 'text is required — the plan item to add.';
            entries.push({ text, sourceRaw: entry?.source });
          }
        }
        if (!entries.length) {
          const t = String(args.text ?? '').trim();
          if (!t) return 'text is required — the plan item to add.';
          entries.push({ text: t, sourceRaw: args.source });
        }
        // Every named source is checked before a single item is added: one bad entry
        // refuses the whole call and the plan keeps the shape it had.
        const sources: (string | undefined)[] = [];
        for (const e of entries) {
          const named = sourceFor(e.sourceRaw);
          if (!named.ok) return named.error;
          sources.push(named.source);
        }
        if (!items.length) nextId = 1;
        for (const [i, e] of entries.entries()) {
          const item: TodoItem = { id: newId(), text: e.text, status: 'pending' };
          const source = sources[i];
          if (source) item.source = source;
          items.push(item);
          // An item naming a source claims its open promise: the design line is carried
          // by a task again.
          claimPromise(source);
        }
        notify?.();
        return `Added ${entries.length}. Plan:\n${render()}`;
      }
      if (action === 'start' || action === 'complete' || action === 'uncomplete') {
        const hit = resolve(args);
        if ('error' in hit) return hit.error;
        const t = items[hit.idx]!;
        if (action === 'complete') {
          const claim = evidenceFor(t, normalizeEvidence(args.evidence), receipts);
          if (!claim.ok) return claim.error;
          t.status = 'done';
          if (claim.refs?.length) t.evidence = [...claim.refs];
          else delete t.evidence;
          notify?.();
          return `${describeItem(t)}.`;
        }
        // Taking a claim back takes its refs with it: an evidence ref stands behind a
        // claim that is made, and this one is no longer.
        t.status = action === 'start' ? 'in_progress' : 'pending';
        delete t.evidence;
        notify?.();
        return `${describeItem(t)}.`;
      }
      if (action === 'update') {
        const text = String(args.text ?? '').trim();
        if (!text) return 'text is required — the new item text.';
        const id = normalizeId(args.id);
        const item = id ? items.find((t) => t.id === id) : undefined;
        if (!item) return `Plan item ${String(args.id ?? '')} not found — update needs the item's id.\n${render()}`;
        const named = sourceFor(args.source);
        if (!named.ok) return named.error;
        const priorSource = item.source;
        const priorText = item.text;
        item.text = text;
        if (named.source) item.source = named.source;
        else delete item.source;
        // An item moved off its source returns that source to the inventory — with the
        // text it carried while it answered to it — when no other live item carries it.
        if (priorSource && !sameSource(priorSource, named.source) && !carried(priorSource, items)) {
          releasePromise(priorSource, priorText);
        }
        claimPromise(named.source);
        notify?.();
        return `${describeItem(item)}.`;
      }
      if (action === 'remove') {
        const hit = resolve(args);
        if ('error' in hit) return hit.error;
        const removed = items[hit.idx]!;
        items = items.filter((t) => t.id !== removed.id);
        // A removed item that was not done leaves its source unassigned when no other
        // live item carries it; a done item's source is closed by its claim and leaves
        // nothing.
        if (removed.status !== 'done' && removed.source && !carried(removed.source, items)) {
          releasePromise(removed.source, removed.text);
        }
        notify?.();
        return `Plan item ${removed.id} (${removed.text}) removed.`;
      }
      if (action === 'clear') {
        // Every item leaves, so nothing carries a source afterwards: each sourced item
        // that was not done leaves its source, one record per source.
        for (const t of items) if (t.status !== 'done' && t.source) releasePromise(t.source, t.text);
        reset();
        notify?.();
        return 'Plan cleared.';
      }
      if (action === 'decide') {
        // A decision closes an open promise by naming its source (exact, then ignoring
        // case) or its text, and keeps the reason: a design change is recorded, not
        // silence. A closed record stays in `promises()` as the audit trail.
        const text = String(args.text ?? '').trim();
        const reason = String(args.reason ?? '').trim();
        if (!reason) return `A decision names its reason — say why this promise needs no task.\n${promiseList()}`;
        const open = openPromises();
        const hit = open.find((p) => p.source === text)
          ?? open.find((p) => p.source.toLowerCase() === text.toLowerCase())
          ?? open.find((p) => p.text === text)
          ?? open.find((p) => p.text.toLowerCase() === text.toLowerCase());
        if (!hit) return `No unassigned promise named "${text}".\n${promiseList()}`;
        hit.decision = reason;
        notify?.();
        return `Promise closed — ${hit.source}: ${reason}.`;
      }
      return 'action is required — list|set|add|start|complete|uncomplete|update|remove|clear|decide.';
    },
  };
}
