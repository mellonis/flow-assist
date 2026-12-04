// What a checkpoint's frame must hold: the strings it must show (`has`) and the ones it
// must not (`not`). A scenario declares its expectations where it takes the frame, so
// the check and the picture it is about cannot drift apart. The report lines are the
// script's verdict — held checkpoints, the strings that missed, and the run's totals.

export type FrameExpect = { has?: string[]; not?: string[] };

export const checkFrameExpect = (e: FrameExpect, frameText: string): { ok: true } | { ok: false; missing: string[]; unexpected: string[] } => {
  const missing = (e.has ?? []).filter((s) => !frameText.includes(s));
  const unexpected = (e.not ?? []).filter((s) => frameText.includes(s));
  return missing.length || unexpected.length ? { ok: false, missing, unexpected } : { ok: true };
};

// How many strings a checkpoint checks — the number its held line reports.
export const checkCount = (e: FrameExpect): number => (e.has?.length ?? 0) + (e.not?.length ?? 0);

export const heldLine = (scenario: string, checkpoint: string, checks: number): string => `ok   ${scenario} · ${checkpoint} — ${checks} checks`;

export const missedLines = (scenario: string, checkpoint: string, miss: { missing: string[]; unexpected: string[] }): string[] => [
  ...miss.missing.map((s) => `MISS ${scenario} · ${checkpoint} — missing: "${s}"`),
  ...miss.unexpected.map((s) => `MISS ${scenario} · ${checkpoint} — unexpected: "${s}"`),
];

export const totalsLine = (scenarios: number, checkpoints: number, checks: number, missed: number): string => `scenarios: ${scenarios} · checkpoints: ${checkpoints} · checks: ${checks} · missed: ${missed}`;

export const NO_CHECKS = 'no checks';

// A scenario that declared no expectations is marked, not counted as a pass: a gate
// that stays quiet about an empty scenario reads as green when it checked nothing.
export const noChecks = (declared: number): string[] => (declared ? [] : [NO_CHECKS]);
