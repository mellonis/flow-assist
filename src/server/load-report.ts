// The daemon's load report (`./protocol.ts`'s `DaemonReport`): what its plugin loader
// actually did at boot — the names it kept and the ones it skipped, with the loader's own
// reasons. One pure builder: the daemon hands it the boot facts and stamps the result
// into every `attach` answer. Every skip reason leaves through `redactSecrets`, the choke
// point every channel out of this process shares — a reason may quote what a plugin's
// error said, and a process's error may say a secret.
import { redactSecrets } from '../assistant/secrets.js';
import type { DaemonReport } from './protocol.js';

export function buildLoadReport(input: {
  startedAt: Date;
  loaded: string[];
  skipped: ReadonlyMap<string, string>;
}): DaemonReport {
  return {
    startedAt: input.startedAt.toISOString(),
    loaded: [...input.loaded],
    skipped: [...input.skipped]
      .map(([name, why]) => ({ name, why: redactSecrets(why) }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
  };
}
