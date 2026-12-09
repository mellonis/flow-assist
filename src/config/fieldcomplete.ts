// The chat field's completion beyond a `/command`'s name: the command's argument from
// the values it declares, and — in shell mode — the word being typed as a PATH, the
// way a shell completes one. Both answer in `CompleteResult`, so the field draws and
// takes them through the `:` line's own functions (./commandline.ts): the untyped rest
// after the caret, and the candidates that match as the list over the line — a lone
// one left to complete is a row of its own. A path's row and the tab-walk hint name
// its last segment (the segment being chosen); the value is the full path, what a take
// inserts.
//
// Pure: the directory listing and the real-path check are injected (`PathDeps`), so
// the tests use a tree of their own and the chat hands in the filesystem.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tildePath, unescape, within } from '../assistant/shell.js';
import { completeValues, completeWords, type ArgComplete, type ArgValues, type CompleteResult } from './commands.js';

const NONE = (head = ''): CompleteResult => ({ head, hasSpace: true, best: '', candidates: [] });

// ─── a `/command` and its argument ───────────────────────────────────────────
// `description`: one line on what the command does, said beside its name in the
// completion list.
export type ChatCommandDef = { name: string; values?: ArgValues; complete?: ArgComplete; description?: string };

// `/co` completes the command's name — in the declared order, since the chat's
// commands are listed by what they are for, not alphabetically; a bare `/` lists them
// all (the field's own rule: a slash is a request for the list). `/notes o` completes
// the argument from the command's values (completeValues), and a command that declares
// `complete` has every word of its argument completed from it (completeWords). Anything
// that is not a `/command` completes nothing.
export function completeSlash(text: string, commands: readonly ChatCommandDef[]): CompleteResult {
  if (!text.startsWith('/')) return NONE();
  const rest = text.slice(1);
  const m = rest.match(/^(\S*)(?:\s([\s\S]*))?$/);
  const head = m![1];
  if (m![2] === undefined) {
    const lower = head.toLowerCase();
    const matches = commands.map((c) => c.name).filter((n) => n.toLowerCase().startsWith(lower));
    const best = matches.find((n) => n.toLowerCase() !== lower) ?? matches[0] ?? '';
    const details = Object.fromEntries(commands.filter((c) => c.description && matches.includes(c.name)).map((c) => [c.name, c.description!]));
    return { head, hasSpace: false, best, candidates: matches, ...(Object.keys(details).length ? { details } : {}) };
  }
  const cmd = commands.find((c) => c.name.toLowerCase() === head.toLowerCase());
  if (cmd?.complete) return completeWords(m![2], cmd.complete);
  return cmd?.values ? completeValues(m![2], cmd.values) : NONE();
}

// ─── a path in shell mode ────────────────────────────────────────────────────
// `link`: a symbolic link — the one kind of entry whose real path can lie outside the
// directory it is listed in, and so the only one checked against the roots.
export interface PathEntry { name: string; dir: boolean; link?: boolean }
export interface PathDeps {
  // The shell's directory, where a relative word starts.
  cwd: string;
  // The shell's roots by REAL path; nothing outside them is offered. `[]` — anywhere
  // (the rule `dirAllowed` in assistant/shell.ts keeps).
  roots: readonly string[];
  // The entries of a directory, or null when it cannot be listed.
  list: (abs: string) => PathEntry[] | null;
  // The real location of a path, links followed — what the roots are checked against.
  real: (abs: string) => string;
  // What `~` stands for; the person's home by default.
  home?: string;
  // `/cd`'s own completion: directories only — a file is never an argument to it.
  dirsOnly?: boolean;
  // The directories this session's shell has been — `/cd`'s own offer, above the
  // listing's entries. Newest first; the state keeps the cap (`ShellState.recents`).
  recent?: readonly string[];
}

// The last word of the line, with `\ ` read as a space inside it — the shell's own
// escape, and the one the candidates use.
export function lastWord(text: string): string {
  let i = text.length;
  while (i > 0) {
    const ch = text[i - 1]!;
    if (/\s/.test(ch) && !(i >= 2 && text[i - 2] === '\\')) break;
    i--;
  }
  return text.slice(i);
}
const escapeName = (name: string) => name.replace(/\\/g, '\\\\').replace(/ /g, '\\ ');

const allowed = (real: string, roots: readonly string[]) => !roots.length || roots.some((r) => within(real, r));

// The word under the caret as a path: its directory part is listed (relative to the
// shell's directory; `~` is the home), its last segment is the prefix. A directory
// gets a trailing `/`, a hidden entry is offered only for a word that starts with `.`,
// and a link whose real path is outside the roots — one that leads out — is not
// offered, nor is anything of a directory that is itself outside them. Only the
// directory and its links are resolved: a plain entry of a directory inside the roots
// is inside them, and resolving every entry would cost a syscall each per keystroke.
export function completePath(text: string, deps: PathDeps): CompleteResult {
  const word = lastWord(text);
  const home = deps.home ?? os.homedir();
  const slash = word.lastIndexOf('/');
  const dirPart = slash === -1 ? '' : word.slice(0, slash + 1);
  const base = unescape(word.slice(slash + 1));
  const expanded = unescape(dirPart).replace(/^~(?=\/|$)/, home);
  const absDir = path.resolve(deps.cwd, expanded || '.');
  const realDir = deps.real(absDir);
  // The listing answers only for a directory inside the roots. What was walked is
  // filtered by its own roots rule and never loses to the listing's gate — a word on
  // its way INTO a root finds the walks under it even before the dirname reads well.
  const entries = allowed(realDir, deps.roots) ? deps.list(absDir) : null;
  // What this session's shell has been, above the listing: the word filters them by
  // their path, their `~`-form or their tail; each is DRAWN as its directory's own name
  // (the popup cuts a long row from the right, and the tail is what tells rows apart)
  // and TAKEN as the full path, `~`-shortened and spelled as the field spells a name.
  // Newest first (the state's own order), outside the roots never, one directory once.
  const where = unescape(word);
  const source = deps.recent ?? [];
  const walkedAbs = new Set(source.filter((abs) => allowed(abs, deps.roots)));
  const byValue = new Map<string, string>(); // the path it takes → the name it draws
  for (const abs of source) {
    if (!walkedAbs.has(abs)) continue;
    const shown = tildePath(abs, home); // `~` at a directory's boundary, never at a bare prefix
    // The word matches the UNESCAPED spellings; the escape belongs to what a take writes.
    if (!(abs.startsWith(where) || shown.startsWith(where) || path.basename(abs).startsWith(where))) continue;
    const value = escapeName(shown);
    if (!byValue.has(value)) byValue.set(value, `${escapeName(path.basename(abs))}/`);
  }
  if (!entries) {
    // A listing that cannot be read takes nothing away from what was walked.
    return byValue.size
      ? {
          head: word,
          hasSpace: true,
          best: [...byValue.keys()].find((c) => c !== word) ?? [...byValue.keys()][0]!,
          candidates: [...byValue.keys()],
          names: Object.fromEntries(byValue),
        }
      : NONE(word);
  }
  // A row names the segment being chosen — the entry's own name with the `/` a
  // directory keeps — while the value is the full path under the typed word, what a
  // take inserts (`CompleteResult.names` holds why that name is never ambiguous, and
  // who leaves the map off). A directory the walk already offers in the same place is
  // one row, not two: the join is taken through the listing's REAL directory, the
  // vocabulary the walk's records live in — a symlinked ancestor names the walk's row
  // as its own.
  const names: Record<string, string> = { ...Object.fromEntries(byValue) };
  const listed = entries
    .filter((e) => e.name.startsWith(base) && (base.startsWith('.') || !e.name.startsWith('.')))
    .filter((e) => !deps.dirsOnly || e.dir)
    .filter((e) => !e.link || allowed(deps.real(path.join(absDir, e.name)), deps.roots))
    .filter((e) => !walkedAbs.has(path.join(realDir, e.name)))
    // Plain code-unit order, as `ls` sorts in the C locale — the same on every machine.
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((e) => {
      const name = `${escapeName(e.name)}${e.dir ? '/' : ''}`;
      const value = `${dirPart}${name}`;
      names[value] = name;
      return value;
    });
  const candidates = [...byValue.keys(), ...listed];
  const best = candidates.find((c) => c !== word) ?? candidates[0] ?? '';
  return { head: word, hasSpace: true, best, candidates, names };
}

// The filesystem's listing for `PathDeps.list`: a link counts as a directory when
// its target is one; a path that is not a directory, or cannot be read, is null.
export function listDirectory(abs: string): PathEntry[] | null {
  try {
    return fs.readdirSync(abs, { withFileTypes: true }).map((d) => {
      const link = d.isSymbolicLink();
      let dir = d.isDirectory();
      if (link) { try { dir = fs.statSync(path.join(abs, d.name)).isDirectory(); } catch { dir = false; } }
      return { name: d.name, dir, link };
    });
  } catch { return null; }
}
