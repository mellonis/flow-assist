// What a schedule that missed its slots hands its run: the missed instants as DATA, newest
// first, each one a fact the model reads — never an instruction and never a person's words.
// The page is bounded: a night's sleep fits, a month's does not, and the tail is one count
// instead of a wall of rows.
import type { PipelineFact } from '../server/protocol.js';

// How many missed instants one catch-up run names. The rest are counted in one line; the
// number is a named constant (not a config key) because it is the page's shape, not a
// preference: the model reads a whole night, and the ledger keeps the count.
export const CATCHUP_LINES = 20;

// Why an instant in the pack is late. The words are the design's own: the file decides
// whether the work is still meaningful, the host only says what happened to the clock.
export const CATCHUP_REASON = 'missed, the machine slept';

// One planned instant as the pack keeps it.
export interface CatchupSlot {
  plannedAt: string;
  reason: string;
}

// The instant on the schedule's own wall, for the person and the model to read: the zone's
// local date and time beside the ISO stamp the dedupe key is made of.
function wallText(iso: string, tz: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(iso));
    const at = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
    return `${at('year')}-${at('month')}-${at('day')} ${at('hour')}:${at('minute')}`;
  } catch {
    return iso;
  }
}

const newestFirst = (a: string, b: string): number => Date.parse(b) - Date.parse(a);

// The pack's lines: the newest `CATCHUP_LINES` instants, newest first, and how many were
// left out. A run whose slots fit the page answers `more: 0`.
export function catchupPack(instants: readonly string[]): { lines: CatchupSlot[]; more: number } {
  const sorted = [...instants].sort(newestFirst);
  const lines = sorted.slice(0, CATCHUP_LINES).map((plannedAt) => ({ plannedAt, reason: CATCHUP_REASON }));
  return { lines, more: Math.max(0, sorted.length - lines.length) };
}

// The tail a window may have left out beyond the instants it enumerated: how many older
// missed slots the walk counted but did not keep, and whether the window reached five
// years back at all.
export interface CatchupTail {
  dropped?: number;
  beyondHorizon?: boolean;
}

// The pack as the launch's facts: one `planned` fact per line, then one count when slots
// were left out — the page's own tail and the walk's dropped slots together, so no missed
// slot disappears without a count. Only a window that reached the occurrence horizon says
// a span instead of a number.
export function catchupFacts(instants: readonly string[], tz: string, tail: CatchupTail = {}): PipelineFact[] {
  const { lines, more } = catchupPack(instants);
  const facts: PipelineFact[] = lines.map((slot) => ({
    label: 'planned',
    text: `${wallText(slot.plannedAt, tz)} (${slot.plannedAt}) — ${slot.reason}`,
  }));
  const dropped = tail.dropped ?? 0;
  const moreTotal = more + dropped;
  if (moreTotal > 0) {
    const older = tail.beyondHorizon ? ', and slots older than five years were not counted' : '';
    facts.push({ label: 'more', text: `${moreTotal} more missed slots${dropped > 0 ? ' (the oldest dropped)' : ''}${older}` });
  } else if (tail.beyondHorizon) {
    facts.push({ label: 'more', text: 'missed slots older than five years were dropped' });
  }
  return facts;
}

// A slot that fires on time still tells its run which instant it was planned for.
export function plannedFacts(instants: readonly string[], tz: string): PipelineFact[] {
  return [...instants].sort(newestFirst).slice(0, CATCHUP_LINES).map((plannedAt) => ({
    label: 'planned',
    text: `${wallText(plannedAt, tz)} (${plannedAt})`,
  }));
}
