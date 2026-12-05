// The daemon's load report (`./protocol.ts`'s `DaemonReport`): what its plugin loader
// actually did at boot — the names it kept and the ones it skipped, with the loader's own
// reasons — and whether the daemon's own binary file was replaced under it. One pure
// builder: the daemon hands it the boot facts and stamps the result into every `attach`
// answer. Every skip reason leaves through `redactSecrets`, the choke point every channel
// out of this process shares — a reason may quote what a plugin's error said, and a
// process's error may say a secret.
import fs from 'node:fs';
import { redactSecrets } from '../assistant/secrets.js';
import type { DaemonReport } from './protocol.js';

export function buildLoadReport(input: {
  startedAt: Date;
  loaded: string[];
  skipped: ReadonlyMap<string, string>;
  // Whether the daemon's own binary file was replaced since boot (see
  // `binaryChangedSince`). The report carries it only while it holds: an unchanged daemon
  // says nothing of its binary, and the wire keeps no addition.
  binaryChanged?: boolean;
}): DaemonReport {
  return {
    startedAt: input.startedAt.toISOString(),
    ...(input.binaryChanged ? { binaryChanged: true } : {}),
    loaded: [...input.loaded],
    skipped: [...input.skipped]
      .map(([name, why]) => ({ name, why: redactSecrets(why) }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
  };
}

// Whether the daemon's own binary file was replaced after the process took its boot
// stamp — the file at `execPath` carries a different mtime now. A start stamp of `null`
// (the file could not be stat'ed at boot) leaves nothing to compare, and a file that
// cannot be stat'ed now gives nothing either: the hint claims a replacement only on
// evidence. It answers the fact and never names where the file is — no path is returned
// or recorded.
export function binaryChangedSince(
  mtimeMsAtStart: number | null,
  execPath: string,
  stat: (path: string) => { mtimeMs: number } = fs.statSync,
): boolean {
  if (mtimeMsAtStart === null) return false;
  try {
    return stat(execPath).mtimeMs !== mtimeMsAtStart;
  } catch {
    return false;
  }
}
