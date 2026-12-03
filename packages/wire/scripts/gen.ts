// The artifact generator: the zod source is the truth, and `schema.json` is what a client
// in another language reads. Byte determinism is the pin — `renderSchema` sorts every
// object's keys, so the same source renders the same bytes and a regen is a no-op diff.
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import { WireFrame, WIRE_V } from '../src/wire.js';

/** The wire document, rendered from the source with sorted keys and a trailing newline. */
export function renderSchema(): string {
  const body = z.toJSONSchema(WireFrame, { target: 'draft-2020-12' }) as Record<string, unknown>;
  // `$id` names the document; nothing serves that address.
  const document = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: `https://flow-assist.dev/wire/v${WIRE_V}/schema.json`,
    title: `flow-assist wire ${WIRE_V}`,
    version: WIRE_V,
    ...body,
  };
  return `${JSON.stringify(sorted(document), null, 2)}\n`;
}

/** Write the rendered document over the checked-in artifact. */
export function writeSchema(target: URL = new URL('../schema.json', import.meta.url)): void {
  fs.writeFileSync(fileURLToPath(target), renderSchema());
}

// Run as a script (`bun run scripts/gen.ts`) writes the artifact; imported by a test it
// only offers the renderer.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) writeSchema();

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted((value as Record<string, unknown>)[key])]));
  }
  return value;
}
