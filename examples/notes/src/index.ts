// A minimal flow-assist plugin: a notebook the assistant can read and add to.
// It has no screen of its own — only tools for the model and one command, on the `:`
// line and in the chat — which is the smallest useful plugin (docs/plugins.md walks
// through it).
//
// Enable it with a link: `ln -s ../examples/notes plugins-enabled/notes`.
// The notebook is `notes.md` in the directory the app starts in, or the file
// set with `config set plugins.notes.file <path>`.
import fs from 'node:fs';
import path from 'node:path';

type Ctx = {
  reportChange?: (change: { title: string; before: string; after: string }) => void;
  reportView?: (kind: string, data: unknown) => void;
};

// The settings, in the host's zod — exported beside the builder so `config set` can
// read them without building the plugin. `file` is a path, so it carries no mark
// (`modelMaySet`): the model reads the key and never changes it.
export const configSchema = (z: any) => z.object({ file: z.string().optional() }).optional();

// The skill the plugin serves: how to write a note. Its id is `mcp/<server>/<skill-path>`;
// the notes plugin talks to no server of its own, so `notes` stands in for the server's
// name. The host asks for the list whenever it reads the skill list, so the hook answers
// at once from what the plugin already holds, and `read()` answers the skill's text.
const NOTES_STYLE = `# Writing notes

- One note is one line starting with \`- \`, the thing to do first.
- Keep it short: the notebook is a list the person reads at a glance.
- Add a note only when the person asked; never rewrite what is there.
`;

const NOTES_STYLE_HASH = '4308e0dcded56eb1dbd6265c5610b59a2c41254ad018fd4ba801fa226dd33960';

export default function buildNotesPlugin({ config, make, z }: any) {
  const file = (): string => config?.plugins?.notes?.file ?? path.join(process.cwd(), 'notes.md');
  const read = (): string => (fs.existsSync(file()) ? fs.readFileSync(file(), 'utf8') : '');

  return make('notes', {
    name: 'notes',
    // Validated by the host for `config set plugins.notes.<key>`.
    configSchema: configSchema(z),

    // One served skill: the notes style. The host offers it to the model only once the
    // person approved it, and a served skill is never preloaded.
    skills: () => [{
      id: 'mcp/notes/notes-style',
      name: 'notes-style',
      description: 'How to write a note in the notebook',
      path: 'notes://notes-style/SKILL.md',
      hash: NOTES_STYLE_HASH,
      filePaths: ['SKILL.md'],
      read: async (file?: string) => (file && file !== 'SKILL.md'
        ? { ok: false as const, message: `no such file ${file} — this skill holds SKILL.md only` }
        : { ok: true as const, text: NOTES_STYLE }),
    }],

    // A tool group: what the model may call. A tool marked `write` makes the chat
    // pause for the person's y/n before it runs.
    tools: [{
      id: 'notes',
      tools: [
        {
          type: 'function',
          function: {
            name: 'notes_read',
            description: 'Read the notebook (a markdown list of notes).',
            parameters: { type: 'object', properties: {}, required: [] },
          },
        },
        {
          type: 'function',
          function: {
            name: 'notes_add',
            description: 'WRITE: add one note to the notebook. The person confirms it first.',
            parameters: { type: 'object', properties: { text: { type: 'string', description: 'The note.' } }, required: ['text'] },
          },
          write: true,
        },
      ],
      async exec(name: string, args: Record<string, unknown>, ctx: Ctx): Promise<string> {
        if (name === 'notes_read') return read() || '(the notebook is empty)';
        if (name === 'notes_add') {
          const text = String(args.text ?? '').trim();
          // A write refuses by throwing: whatever it returns counts as done.
          if (!text) throw new Error('text is required. Nothing was changed.');
          const before = read();
          const after = `${before}${before && !before.endsWith('\n') ? '\n' : ''}- ${text}\n`;
          fs.writeFileSync(file(), after);
          // What the write changed: the chat shows it as a diff; the model never gets it.
          ctx?.reportChange?.({ title: path.basename(file()), before, after });
          // A block of this plugin's own, drawn by `viewRenderers.note` below. Display
          // only — the model reads the returned text.
          ctx?.reportView?.('note', { text });
          return `Added to ${path.basename(file())}.`;
        }
        throw new Error(`Unknown tool: ${name}`);
      },
    }],

    // How this plugin's blocks are drawn: data in, lines of spans out. Colours are the
    // chat palette's tokens; the host cuts each line to the width. The marker is
    // `chrome`: painted, never copied, so a drag over the row takes the note alone.
    viewRenderers: {
      note: (data: { text?: string }) => [[{ text: '✎ ', color: 'accent', chrome: true }, { text: `note: ${String(data?.text ?? '')}` }]],
    },

    // `:notebook` on the command line, and `/notebook` in the chat (`chat: true`) — how
    // many notes there are. The chat's own commands keep their names, `/notes` among
    // them, so this one has a name of its own. On the line the answer is the one-row
    // message; in the chat it is a note in the conversation, shown to the person and
    // never sent to the model. A command that cannot act returns the line that says
    // what to do next — the `:` line prints what a command returns.
    commands: [{
      name: 'notebook',
      usage: 'notebook',
      description: 'Count the notes in the notebook',
      chat: true,
      run: (ctx: { surface?: 'line' | 'chat'; say?: (text: string) => void; showMessage?: (message: string) => void }) => {
        // Nothing to count: the notebook is not started yet. The answer is RETURNED —
        // one line, saying what starts it.
        if (!fs.existsSync(file())) return `no ${path.basename(file())} yet — add a note to start it`;
        const count = read().split('\n').filter((line) => line.startsWith('- ')).length;
        const text = `${count} note${count === 1 ? '' : 's'} in ${path.basename(file())}`;
        if (ctx?.surface === 'chat') ctx.say?.(text);
        else ctx?.showMessage?.(text);
      },
    }],
  });
}
