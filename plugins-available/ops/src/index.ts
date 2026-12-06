// flow-assist's own authoring help: `plugin_new` writes a new plugin's skeleton,
// and the plugin ships as a skill (`plugin-create`). `brainOnly` — no screen of
// its own; loading it in the client would import its module to draw nothing
// (docs/plugins.md, "Where the halves run").
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKELETONS = fileURLToPath(new URL('../skills/plugin-create/skeletons/', import.meta.url));

// The manifest next to this module: the numbers this host is built for. A
// skeleton takes them from here, never from the skill's text.
const manifest = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../manifest.json', import.meta.url)), 'utf8')) as {
  hostApi?: number | number[];
  flowtty?: string;
};
const hostApi: number = Array.isArray(manifest.hostApi) ? (manifest.hostApi.at(-1) ?? 1) : (manifest.hostApi ?? 1);

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export default function buildOpsPlugin({ make }: any) {
  return make('ops', {
    name: 'ops',

    tools: [{
      id: 'ops',
      tools: [
        {
          type: 'function',
          function: {
            name: 'plugin_new',
            description: 'WRITE: write a flow-assist plugin skeleton (manifest, package, entry module, README) into a new directory. The person confirms it first.',
            parameters: {
              type: 'object',
              properties: {
                name: { type: 'string', description: 'The plugin name - letters, digits, dot, underscore, dash, starting with a letter or digit.' },
                description: { type: 'string', description: 'One line on what the plugin is, for its manifest.' },
                dir: { type: 'string', description: 'Target directory relative to the working directory (default: the name).' },
              },
              required: ['name'],
            },
          },
          write: true,
        },
      ],
      async exec(name: string, args: Record<string, unknown>): Promise<string> {
        if (name !== 'plugin_new') throw new Error(`Unknown tool: ${name}`);
        const pluginName = String(args.name ?? '').trim();
        if (!NAME.test(pluginName)) {
          throw new Error(`invalid name «${pluginName}» - letters, digits, dot, underscore, dash, starting with a letter or digit. Nothing was changed.`);
        }
        const description = String(args.description ?? '').trim() || 'A flow-assist plugin';
        const raw = String(args.dir ?? pluginName).trim();
        const root = process.cwd();
        const target = path.resolve(root, raw);
        const outside = target !== root && !target.startsWith(root + path.sep);
        const climbs = raw.split(/[\\/]+/).includes('..');
        if (path.isAbsolute(raw) || outside || climbs) {
          throw new Error(`refused: «${raw}» is outside the working directory. Nothing was changed.`);
        }
        if (fs.existsSync(target) && fs.readdirSync(target).length) {
          throw new Error(`refused: «${raw}» already exists and is not empty. Nothing was changed.`);
        }

        const files = ['manifest.json', 'package.json', 'src/index.ts', 'README.md'];
        const merged = (text: string): string =>
          text
            .replaceAll('___NAME___', pluginName)
            .replaceAll('___DESCRIPTION___', description)
            .replaceAll('___HOST_API___', String(hostApi))
            .replaceAll('___FLOWTTY___', String(manifest.flowtty ?? ''));
        const written: string[] = [];
        try {
          for (const rel of files) {
            const out = path.join(target, rel);
            fs.mkdirSync(path.dirname(out), { recursive: true });
            fs.writeFileSync(out, merged(fs.readFileSync(path.join(SKELETONS, rel), 'utf8')));
            written.push(out);
          }
        } catch (e) {
          for (const f of written) {
            try { fs.rmSync(path.dirname(f), { recursive: true, force: true }); } catch { /* the error the caller sees is the write's own */ }
          }
          throw e;
        }
        return `Wrote ${written.length} files into ${path.relative(root, target) || '.'}.\n`
          + `Next: read src/index.ts and cut what the task does not need; ln -s ../${pluginName} plugins-enabled/${pluginName}; plugins trust ${pluginName}.`;
      },
    }],
  });
}
