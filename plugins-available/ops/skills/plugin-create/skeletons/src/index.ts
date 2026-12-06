import fs from 'node:fs';
import path from 'node:path';

// A flow-assist plugin: a builder that returns the shape, wrapped in `make`.
// This is the smallest useful skeleton. docs/plugins.md — the contract (every
// hook, every key of this shape). Do not spread `host.services`; hand it along
// and read members at call time (docs/plugins.md, "What a plugin is given").
export default function build___NAME___Plugin({ config, make, z }: any) {
  const state = { open: true, items: [] as string[] };
  const file = (): string => config?.plugins?.___NAME___?.file ?? path.join(process.cwd(), '___NAME___.md');

  return make('___NAME___', {
    name: '___NAME___',

    // The plugin's own settings — `config set plugins.___NAME___.<key>`. A key the
    // model may change is marked `modelMaySet`; a path it must not change stays
    // unmarked and is the person's alone.
    configSchema: (z: any) =>
      z.object({ file: z.string().optional() }).optional(),

    // The tool group the model calls. A tool marked `write` pauses the chat for
    // the person's y/n; a write REFUSES BY THROWING — a returned string counts as
    // done, so anything wrong throws before touching anything (`Nothing was changed.`).
    tools: [{
      id: '___NAME___',
      tools: [
        {
          type: 'function',
          function: {
            name: '___NAME____read',
            description: 'Read what this plugin holds.',
            parameters: { type: 'object', properties: {}, required: [] },
          },
        },
        {
          type: 'function',
          function: {
            name: '___NAME____write',
            description: 'WRITE: store one line in this plugin. The person confirms it first.',
            parameters: { type: 'object', properties: { text: { type: 'string', description: 'The line.' } }, required: ['text'] },
          },
          write: true,
        },
      ],
      async exec(name: string, args: Record<string, unknown>, ctx: any): Promise<string> {
        if (name === '___NAME____read') return state.items.join('\n') || '(nothing yet)';
        if (name === '___NAME____write') {
          const text = String(args.text ?? '').trim();
          if (!text) throw new Error('text is required. Nothing was changed.');
          const before = state.items.join('\n');
          state.items.push(text);
          // What the write changed: the chat shows it as a diff; the model never
          // gets it. `ctx` has no `reportChange` outside a chat — ask for it.
          ctx?.reportChange?.({ title: '___NAME___', before, after: state.items.join('\n') });
          return 'Done.';
        }
        throw new Error(`Unknown tool: ${name}`);
      },
    }],

    // See the plugin's screen and act on it. `keycaps` returns [] while the
    // screen is not active — WITHOUT a screen, always []. The host mounts the
    // surface only while this list is non-empty.
    keys: {
      open: 'o',
    },
    keycaps: ({ host }: any) => {
      const cap = host.keyCap('open');
      return cap ? [`${cap} open`] : [];
    },
    // The key that leads in, on the start screen. Match it to a `keycaps` line.
    entry: ['open'],

    // `:___NAME___` on the `:` line, and `/___NAME___` in the chat (`chat: true`).
    commands: [{
      name: '___NAME___',
      usage: '___NAME___',
      description: 'Say how many lines this plugin holds',
      chat: true,
      run: (ctx: any) => {
        const text = `${state.items.length} line${state.items.length === 1 ? '' : 's'}`;
        if (ctx?.surface === 'chat') ctx.say?.(text);
        else ctx?.showMessage?.(text);
      },
    }],

    // The components the host mounts. `view` is the plugin's full screen; every
    // other slot is furniture and is always mounted. Size the surface by
    // `host.useSurfaceSize()`, never by the terminal.
    components: {
      view: ({ ui, host }: any) => function ___NAME___View() {
        const [count, setCount] = ui.useState(0);
        const { width, height } = host.useSurfaceSize();
        return ui.h(ui.Box, { width, height, flexDirection: 'column', padding: 1 },
          ui.h(ui.Text, { bold: true }, '___NAME___'),
          ui.h(ui.Text, null, `${state.items.length} line${state.items.length === 1 ? '' : 's'}`),
          ui.h(ui.Button, { onPress: () => setCount((c: number) => c + 1) }, `pressed ${count}×`),
        );
      },
    },

    // Once, before any component mounts: seed the store here. What the footer
    // reads (`host.store.<name>`) is written SYNCHRONOUSLY in the setter — the
    // host draws the footer before the component re-renders.
    setup: ({ host }: any) => {
      (host.store as Record<string, unknown>).___NAME___ = { open: state.open };
    },
  });
}
