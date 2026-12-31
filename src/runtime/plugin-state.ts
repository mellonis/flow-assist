// The per-plugin directory under the host's state directory: where a plugin keeps state
// of its own (a cursor, a cache) — never the person's files. Made on the call, readable
// only by the person who runs the host, and resolved on every call as `hostStateDir()` is.
import fs from 'node:fs';
import path from 'node:path';
import { hostStateDir } from '../config/load.js';
import { isPluginName, shownName } from '../loader/trust.js';

export function pluginStateDirFor(name: string): string {
  if (!isPluginName(name)) throw new Error(`not a plugin name: ${shownName(name)}`);
  const dir = path.join(hostStateDir(), 'plugins', name);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
