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

// The pack as the launch's facts: one `planned` fact per line, then one `more` count when
// the page was cut. Each fact names its ISO instant, so the run and the ledger agree on
// which slot they are talking about.
export function catchupFacts(instants: readonly string[], tz: string): PipelineFact[] {
  const { lines, more } = catchupPack(instants);
  const facts: PipelineFact[] = lines.map((slot) => ({
    label: 'planned',
    text: `${wallText(slot.plannedAt, tz)} (${slot.plannedAt}) — ${slot.reason}`,
  }));
  if (more > 0) facts.push({ label: 'more', text: `${more} more missed slots` });
  return facts;
}

// A slot that fires on time still tells its run which instant it was planned for.
export function plannedFacts(instants: readonly string[], tz: string): PipelineFact[] {
  return [...instants].sort(newestFirst).slice(0, CATCHUP_LINES).map((plannedAt) => ({
    label: 'planned',
    text: `${wallText(plannedAt, tz)} (${plannedAt})`,
  }));
}
