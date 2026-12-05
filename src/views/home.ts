// The host's own start screen.
//
// A plugin is a guest: mounting every plugin component from the first frame would
// draw a plugin's own screen — a tracker plugin's board, with no board chosen saying
// "No board data" — over an assistant that had not been asked for a board. Until the
// person opens something of its own, the screen is the HOST's: who this is, and what
// can be done from here.
import { createElement as h } from 'react';
import { Box, Text } from '@flowtty/react';
import { cellWidth } from '../cells.js';
import { bindingGlyph } from '../playback/keys.js';
import { shownName, untrustedText, type Untrusted } from '../loader/trust.js';

// ƒ — the assistant's mark — drawn large with box-drawing characters: the hook, the
// crossbar, the tail. Every glyph here is a single narrow-width code point, so the
// rows line up in any terminal.
export const LOGO = [
  '    ╭──╮',
  '    │   ',
  '  ╶─┼─╴ ',
  '    │   ',
  ' ╰──╯   ',
];

interface HomePlugin { name: string; description?: string; entry?: string[]; tools?: unknown[]; aiTools?: unknown[] }

export function renderHome({ title, plugins, keys, builtins, width = 80, accent, pluginsNote, attachNote, starting = [], untrusted = [], trustNotes = [], configNotes = [] }: {
  title: string;
  plugins: HomePlugin[];
  // The resolved key map — so what is shown is what is bound NOW.
  keys: Record<string, string[]>;
  // Names of the host's own plugins: they are the host, not something to list.
  builtins: string[];
  // Terminal width, to size the column of descriptions.
  width?: number;
  accent?: string;
  // Where the host looked for plugins and found none. Shown in the plugins' place, so
  // an empty list says where it came from instead of just being missing.
  pluginsNote?: string;
  // The one line at the daemon's attach (`src/runtime/daemon-compare.ts`, composed at
  // the `pluginsNote` seam in `src/runtime/app.tsx`): what its loader has not taken up.
  // Shown on its own quiet line beside the guest list — there the plugins' empty place
  // has yielded, and the disagreement must reach the person whatever is listed.
  attachNote?: string;
  // The plugins still starting — a remote plugin's handshake, a plugin waiting on its
  // servers. Named on one quiet line under the list until each has joined or failed.
  starting?: string[];
  // Enabled plugins the person has not trusted (src/loader/trust.ts): never loaded, so
  // never starting; each on a quiet line of its own under the list, with the command
  // that trusts it.
  untrusted?: Untrusted[];
  // What is said of the trust records, each on a quiet line under the list: the plugins
  // the first start trusted, a record that cannot be read.
  trustNotes?: string[];
  // What of the config the start does not apply (a theme value it cannot take, a key
  // from the old format), each on a quiet line under the list.
  configNotes?: string[];
}) {
  const cap = (action: string) => bindingGlyph(keys[action]);
  // What a person can do from here, each only if its key is bound.
  const doors: Array<[string, string]> = [
    [cap('chat'), 'talk to the assistant'],
    [cap('commandLine'), 'commands — try :help'],
    // No key quits by default — then the way out is the command, and the screen says so.
    [cap('quit') || (cap('commandLine') ? `${cap('commandLine')}q` : ''), 'quit'],
  ].filter(([key]) => key) as Array<[string, string]>;
  const pad = Math.max(...doors.map(([key]) => cellWidth(key)), 1);

  // Guests: enabled plugins, and the keys each one binds — the way in to a plugin
  // that has a screen of its own. A tool-only plugin has none and is named as such.
  const guests = plugins.filter((p) => !builtins.includes(p.name)).map((p) => {
    // Only the keys the plugin NAMES as its way in (`entry`). Listing every key it
    // binds read as instructions — "⏎ open" beside a tracker with no board open —
    // and pressing them did nothing.
    const bound = (p.entry ?? [])
      .map((action) => ({ action, key: cap(action) }))
      .filter((b) => b.key);
    const tools = (p.tools?.length ?? 0) + (p.aiTools?.length ?? 0) > 0;
    return { name: p.name, description: p.description, keys: bound.map((b) => b.key).join(' '), tools };
  });
  const nameW = Math.max(0, ...guests.map((g) => cellWidth(g.name)));
  const keyW = Math.max(0, ...guests.map((g) => cellWidth(g.keys)));
  // As wide as the longest description needs, within what the screen leaves and a
  // measure that still reads as a list (not a paragraph across the terminal).
  const longest = Math.max(0, ...guests.map((g) => cellWidth(g.description ?? 'tools for the assistant')));
  const descW = Math.max(16, Math.min(longest, 56, width - nameW - keyW - 12));
  // A line wider than the screen wraps rather than running off it.
  const quiet = (key: string, text: string) => h(Box, { key, width: Math.min(cellWidth(text), Math.max(16, width - 6)), flexShrink: 0 },
    h(Text, { dim: true, wrap: 'wrap' }, text));
  const untrustedRows = untrusted.map((u) => quiet(`untrusted:${u.name}`, `  ${shownName(u.name)}  ${untrustedText(u)}`));

  // Centred on the screen as ONE block; inside it the rows keep a common left edge,
  // so the column of keys reads as a column.
  return h(Box, { flexGrow: 1, width: '100%', flexDirection: 'column', justifyContent: 'center', alignItems: 'center' },
    h(Box, { flexDirection: 'column', gap: 1 },
    h(Box, { flexDirection: 'row', gap: 3 },
      h(Box, { flexDirection: 'column', flexShrink: 0 }, LOGO.map((row, i) => h(Text, { key: i, bold: true, color: accent }, row))),
      h(Box, { flexDirection: 'column', justifyContent: 'center' },
        h(Text, { bold: true }, title),
        h(Text, { dim: true }, 'an assistant in your terminal'))),
    h(Box, { flexDirection: 'column' },
      doors.map(([key, label]) => h(Box, { key: label, flexDirection: 'row' },
        h(Text, { bold: true, color: accent }, key + ' '.repeat(Math.max(0, pad + 2 - cellWidth(key)))),
        h(Text, null, label)))),
    guests.length || untrusted.length
      ? h(Box, { flexDirection: 'column' },
          h(Text, { dim: true }, 'plugins'),
          guests.map((g) => h(Box, { key: g.name, flexDirection: 'row' },
            // Three columns — name, the key that leads in, what it is — each padded to
            // its widest cell, so the descriptions start on one vertical line.
            h(Text, null, `  ${g.name}${' '.repeat(Math.max(0, nameW - cellWidth(g.name)))}`),
            keyW ? h(Text, { bold: true, color: accent }, `  ${g.keys}${' '.repeat(Math.max(0, keyW - cellWidth(g.keys)))}`) : null,
            // A long description WRAPS inside its column, so its next line starts under
            // its first — it neither runs off the screen nor stretches the block.
            h(Box, { width: descW, marginLeft: 2, flexShrink: 0 },
              h(Text, { dim: true, wrap: 'wrap' }, g.description ?? (g.tools ? 'tools for the assistant' : ''))))),
          untrustedRows)
      : pluginsNote
        ? h(Box, { flexDirection: 'column' },
            h(Text, { dim: true }, 'plugins'),
            // A path can be longer than the screen; it wraps rather than running off.
            h(Box, { width: Math.min(cellWidth(pluginsNote), Math.max(16, width - 6)), marginLeft: 2, flexShrink: 0 },
              h(Text, { dim: true, wrap: 'wrap' }, pluginsNote)))
        : null,
    (guests.length || untrusted.length) && attachNote ? quiet('attach', attachNote) : null,
    trustNotes.length ? h(Box, { flexDirection: 'column' }, trustNotes.map((line, i) => quiet(`trust:${i}`, line))) : null,
    configNotes.length ? h(Box, { flexDirection: 'column' }, configNotes.map((line, i) => quiet(`config:${i}`, line))) : null,
    starting.length ? quiet('starting', startingLine(starting)) : null));
}

// `starting: tutor, mcp…` — what has not joined yet.
export const startingLine = (names: string[]) => `starting: ${names.join(', ')}…`;
