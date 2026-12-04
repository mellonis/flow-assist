// A `serve` process over a test's own plugin directories (`brain-daemon.rig.test.ts`):
// the CLI fixes the install's own dirs, and a pin of what `serve` itself does needs a
// plugin the test owns. The settings, the secrets and the repository are read the way
// `main` reads them, so what runs here is the real daemon path from `serve` on.
import { loadConfig } from '../../config/load';
import { refreshSecrets } from '../../assistant/secrets';
import { createPluginRepo } from '../../loader/repo';
import { serve } from '../../server/daemon';

const stateDir = process.env.BRAIN_SERVE_STATE_DIR;
const enabledDir = process.env.BRAIN_SERVE_ENABLED_DIR;
const availableDir = process.env.BRAIN_SERVE_AVAILABLE_DIR;
if (!stateDir || !enabledDir || !availableDir) {
  console.error('BRAIN_SERVE_STATE_DIR, BRAIN_SERVE_ENABLED_DIR and BRAIN_SERVE_AVAILABLE_DIR are required');
  process.exit(1);
}
const config = loadConfig();
refreshSecrets(config);
const repo = createPluginRepo({ availableDir, enabledDir, projectRoot: availableDir });
await serve(stateDir, { config, repo, enabledDir });
