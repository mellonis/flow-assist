// The client's compare: what the daemon's own loader reported (`DaemonReport`,
// src/server/protocol.ts) against what the disk offers — the words the `:plugins` rows
// say, the whole-list note of an attach, and the binary hint. Pure: a report in, the
// verdicts out — no React, no client, no clock the caller cannot see (`startedAt` is
// read as given).
//
// Expected is what the daemon is asked to have loaded: the working entries (the
// `plugins ls` line's `active` — enabled and linked), less the incompatible, the broken
// and the untrusted names, whose rows carry their own states and are never the daemon's
// to answer for. A name outside that set gets no verdict: its row keeps its own state.
// An absent report — a daemon from before this report, on the wire — is silence
// everywhere; so is a name the report lists as loaded. The feature speaks on mismatch
// only.
import type { DaemonReport } from '../server/protocol.js';

export interface ExpectedPlugin {
  name: string;
  // The manifest's `brainOnly` (src/loader/compat.ts): no client half, so the row's own
  // calm claim names the daemon as its loader — the claim this compare checks.
  brainOnly: boolean;
}

// What the row says over its own state, and how loud. `null` — silence — lets the panel
// keep its own words byte for byte.
export type RowVerdict = { text: string; tone: 'warn' | 'error' } | null;

// The daemon's start in the person's own time, as the texts show it (`started <HH:MM>`).
// Shared with the refusals that name a skip (`src/server/screen-broker.ts`), so every
// time a daemon time is shown reads the same.
export const startedHHMM = (iso: string): string => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

// The cost every offer to run `serve --restart` names beside the offer — the design's
// own clause, in its voice. Held here beside the shared words helper and exported to
// every offer (`daemonNote`/`binaryNote` here, `skippedCoach` in
// `src/server/screen-broker.ts`): ONE clause, so no two offers can drift apart. The
// leading em dash is part of it; a sentence keeps its own final punctuation after it.
export const restartCost = ' — a restart ends the work the daemon holds';

// The row's two sayings, in the two voices: a brain-only row checks its claim aloud, a
// two-half row speaks for the daemon alone (its own half may well be active).
const sayings = (brainOnly: boolean, skipped: string | undefined, startedAt: string): { text: string; tone: 'warn' | 'error' } =>
  brainOnly
    ? skipped !== undefined
      ? { text: `daemon-only (brain) — the daemon has NOT loaded it (skipped: ${skipped})`, tone: 'error' }
      : { text: `daemon-only (brain) — the daemon predates it (started ${startedHHMM(startedAt)})`, tone: 'warn' }
    : skipped !== undefined
      ? { text: `the daemon: NOT loaded (skipped: ${skipped})`, tone: 'error' }
      : { text: `the daemon: predates it (started ${startedHHMM(startedAt)})`, tone: 'warn' };

// The expected set = the repo's entries minus incompatible/broken/untrusted names (their
// rows keep their own states): the same list `plugins ls` shows as working.
export function expectedPlugins(
  entries: Array<{ name: string; incompatible?: string; broken?: boolean; brainOnly?: boolean }>,
  untrusted: string[],
): ExpectedPlugin[] {
  const off = new Set(untrusted);
  return entries
    .filter((e) => !e.incompatible && !e.broken && !off.has(e.name))
    .map((e) => ({ name: e.name, brainOnly: e.brainOnly === true }));
}

// What one row says of the daemon's work on that plugin: silence while the daemon holds
// it (the claim stays the panel's to make), the loader's own words when it skipped it,
// and the daemon's start when the plugin is newer than the report (it predates it).
export function daemonRow(name: string, expected: ExpectedPlugin | undefined, report: DaemonReport | undefined): RowVerdict {
  if (!report || !expected) return null;
  if (report.loaded.includes(name)) return null;
  const skip = report.skipped.find((s) => s.name === name);
  return sayings(expected.brainOnly, skip?.why, report.startedAt);
}

// The names the daemon holds which the disk no longer offers its place among — only ever
// noted in a detail view: a running conversation keeps the tools of one.
export function staleNames(expected: ExpectedPlugin[], report: DaemonReport): string[] {
  const offered = new Set(expected.map((e) => e.name));
  return report.loaded.filter((n) => !offered.has(n)).sort();
}

// The whole-list note of an attach: silent while the daemon holds everything expected of
// it (a healthy daemon says nothing anywhere), else the names it has not loaded, the one
// word that picks them up and what that word costs.
export function daemonNote(expected: ExpectedPlugin[], report: DaemonReport | undefined): string | null {
  if (!report) return null;
  const held = new Set(report.loaded);
  const names = expected.map((e) => e.name).filter((n) => !held.has(n)).sort();
  if (!names.length) return null;
  return `the daemon started ${startedHHMM(report.startedAt)} — it has not loaded ${names.length} plugin${names.length === 1 ? '' : 's'}: ${names.join(', ')} — to pick them up ask the person to run \`serve --restart\`${restartCost}`;
}

// The binary hint: silent until the daemon's own file has changed under it. Worded at
// the mechanism's level — the file changed, whatever run style started the process.
export function binaryNote(report: DaemonReport | undefined): string | null {
  if (!report?.binaryChanged) return null;
  return `the daemon's own file has changed since it started — to pick up what is on disk now, ask the person to run \`serve --restart\`${restartCost}`;
}
