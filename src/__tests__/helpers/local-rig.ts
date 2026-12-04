// A test rig's in-process door: a brain of its own and the client the App drives it
// through. The App has no brain (`src/runtime/app.tsx`); the flip's client is the socket
// client, and a test that boots the App keeps the in-process door here, where the rig
// lives (docs/plugins.md, "Where the halves run" is about plugins, not this seam).
import { createBrain, type Brain } from '../../assistant/brain.ts';
import { LocalBrainClient, servicesForBrain } from '../../server/local.ts';
import { sessionsDir } from '../../assistant/sessions.ts';
import { identityToken } from '../../runtime/plugin-identity.ts';
import type { BrainClient } from '../../server/protocol.ts';
import type { HostServices } from '../../runtime/services.ts';

export interface LocalRig {
  // What `renderApp` is handed: the client, built over the App's own services.
  factory: (services: HostServices) => BrainClient;
  // The brain the rig made, for a test that needs to move it (a session added behind
  // the picker, a live conversation's registry); null until the App first asks.
  brain: () => Brain | null;
}

// `wrap` is the test's own client seam (a proxy that fails one verb, a gate that holds
// a reply): it sees the in-process client the App would have used.
export function localBrainRig(config: Record<string, unknown>, wrap?: (local: BrainClient) => BrainClient): LocalRig {
  let made: Brain | null = null;
  let client: LocalBrainClient | null = null;
  let door: BrainClient | null = null;
  const factory = (services: HostServices): BrainClient => {
    if (door) return door;
    made = createBrain({
      config: () => config,
      services: () => servicesForBrain(services as unknown as Record<string, unknown>, (text) => client?.toast(text)),
      notify: () => services.notify(),
      sessionsDir: () => sessionsDir(config),
      canAsk: true,
      pluginToken: identityToken('assistant'),
      exitHook: !!sessionsDir(config),
    });
    client = new LocalBrainClient(made);
    door = wrap ? wrap(client) : client;
    return door;
  };
  return { factory, brain: () => made };
}
