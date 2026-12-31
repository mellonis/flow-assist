// The plugin's own reader for the YAML-subset header of a SKILL.md an MCP server serves.
// The host's reader (src/assistant/skill-file.ts:1-18) is the model and is never imported:
// the plugin is a guest. It reads the same subset:
//
//   key: value          a plain scalar; a ` #` comment ends it; indented lines continue it
//   key: "v" / 'v'      a quoted scalar, unquoted, on one line or several
//   key: > / key: |     a block scalar (folded / literal), `-` and `+` indicators accepted
//   key:                followed by `- item` lines or indented `key: value` lines: read as
//                       JSON (a list of scalars, or a map nested to any depth)
//
// A file that does not open with `---` has an empty frontmatter `{}`; a header that opens
// and never closes is refused. A key the reader cannot represent as the server's JSON is
// refused with the line it stands on — comparing it with the listing then fails and the
// skill does not load, which is the safe direction.

export type ParsedFrontmatter = { ok: true; frontmatter: Record<string, unknown> } | { ok: false; message: string };

const KEY = /^([A-Za-z_][A-Za-z0-9_.-]*):(?:[ \t]+(.*))?$/;
const BLOCK = /^([>|])([+-]?)(\d?)$/;
const ITEM = /^-( |$)/;
const indentOf = (s: string): number => s.length - s.trimStart().length;

// A quoted scalar's text without its quotes, or null when it does not close.
function unquote(raw: string): { value: string; rest: string } | null {
  const q = raw[0]!;
  let out = '';
  for (let i = 1; i < raw.length; i++) {
    const ch = raw[i]!;
    if (q === '"' && ch === '\\') {
      const n = raw[++i];
      if (n === undefined) return null;
      const width = n === 'x' ? 2 : n === 'u' ? 4 : n === 'U' ? 8 : 0;
      if (width) {
        const digits = raw.slice(i + 1, i + 1 + width);
        const code = /^[0-9A-Fa-f]+$/.test(digits) && digits.length === width ? parseInt(digits, 16) : NaN;
        if (Number.isNaN(code) || code > 0x10ffff) return null;
        out += String.fromCodePoint(code);
        i += width;
      } else out += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'r' ? '\r' : n === '0' ? '\0' : n;
    } else if (q === "'" && ch === "'" && raw[i + 1] === "'") { out += "'"; i++; }
    else if (ch === q) return { value: out, rest: raw.slice(i + 1) };
    else out += ch;
  }
  return null;
}

type Row = { raw: string; trimmed: string; indent: number; line: number };
type Value = { ok: true; value: unknown } | { ok: false; error: string };

function parseList(rows: Row[]): Value {
  const base = Math.min(...rows.map((r) => r.indent));
  const out: unknown[] = [];
  let i = 0;
  while (i < rows.length) {
    const row = rows[i]!;
    if (row.indent !== base || !ITEM.test(row.trimmed)) return { ok: false, error: `line ${row.line}: expected "- item"` };
    const rest = row.trimmed.slice(1).trim();
    i++;
    const more: Row[] = [];
    while (i < rows.length && rows[i]!.indent > base) { more.push(rows[i]!); i++; }
    if (!rest) return { ok: false, error: `line ${row.line}: a list item is empty` };
    if (more.length) return { ok: false, error: `line ${more[0]!.line}: a list item is not a scalar` };
    if (rest.startsWith('"') || rest.startsWith("'")) {
      const u = unquote(rest);
      const tail = u?.rest.trim() ?? '';
      if (!u || (tail && !tail.startsWith('#'))) return { ok: false, error: `line ${row.line}: a list item is not a closed quoted scalar` };
      out.push(u.value);
    } else out.push(rest.replace(/\s+#.*$/, '').trim());
  }
  return { ok: true, value: out };
}

function parseValue(rest: string, child: Row[], line: number): Value {
  const block = BLOCK.exec(rest);
  if (block) {
    const pad = Math.min(...child.map((r) => r.indent), Infinity);
    const body = child.map((r) => r.raw.slice(Number.isFinite(pad) ? pad : 0));
    return { ok: true, value: body.join(block[1] === '|' ? '\n' : ' ') };
  }
  if (rest.startsWith('"') || rest.startsWith("'")) {
    const joined = [rest, ...child.map((r) => r.trimmed)].join(' ');
    const u = unquote(joined);
    if (!u) return { ok: false, error: `line ${line}: the quoted value is not closed` };
    const tail = u.rest.trim();
    if (tail && !tail.startsWith('#')) return { ok: false, error: `line ${line}: unexpected text after a quoted value` };
    return { ok: true, value: u.value };
  }
  if (rest === '') {
    if (!child.length) return { ok: true, value: null };
    if (child.some((r) => ITEM.test(r.trimmed))) return parseList(child);
    if (child.every((r) => KEY.test(r.trimmed))) {
      const nested = parseMap(child, 0, child[0]!.indent);
      if (!nested.ok) return nested;
      if (nested.next < child.length) return { ok: false, error: `line ${child[nested.next]!.line}: unexpected indentation` };
      return { ok: true, value: nested.value };
    }
    return { ok: true, value: child.map((r) => r.trimmed).filter(Boolean).join(' ') };
  }
  // A flow collection written as JSON is read as JSON; anything else is a plain scalar.
  if (rest.startsWith('{') || rest.startsWith('[')) {
    try { return { ok: true, value: JSON.parse(rest) }; } catch { /* a plain scalar that starts with a bracket */ }
  }
  const clean = rest.replace(/\s+#.*$/, '').trim();
  return { ok: true, value: [clean, ...child.map((r) => r.trimmed)].filter(Boolean).join(' ') };
}

function parseMap(rows: Row[], start: number, indent: number): { ok: true; value: Record<string, unknown>; next: number } | { ok: false; error: string } {
  const out: Record<string, unknown> = {};
  let i = start;
  while (i < rows.length) {
    const row = rows[i]!;
    if (row.indent < indent) break;
    if (row.indent > indent) return { ok: false, error: `line ${row.line}: unexpected indentation` };
    if (ITEM.test(row.trimmed)) return { ok: false, error: `line ${row.line}: a list item with no key above it` };
    const m = KEY.exec(row.trimmed);
    if (!m) return { ok: false, error: `line ${row.line}: expected "key: value"` };
    const key = m[1]!;
    const rest = (m[2] ?? '').trim();
    i++;
    const childStart = i;
    while (i < rows.length) {
      const r = rows[i]!;
      if (r.indent > indent) { i++; continue; }
      if (r.indent === indent && ITEM.test(r.trimmed)) { i++; continue; }
      break;
    }
    const child = rows.slice(childStart, i);
    if (Object.hasOwn(out, key)) return { ok: false, error: `line ${row.line}: "${key}" is given twice` };
    const parsed = parseValue(rest, child, row.line);
    if (!parsed.ok) return parsed;
    out[key] = parsed.value;
  }
  return { ok: true, value: out, next: i };
}

export function parseFrontmatter(text: string): ParsedFrontmatter {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0]?.trimEnd() !== '---') return { ok: true, frontmatter: {} };
  let close = -1;
  for (let i = 1; i < lines.length; i++) if (lines[i]!.trimEnd() === '---') { close = i; break; }
  if (close < 0) return { ok: false, message: 'the header is not closed — a second --- line is missing' };
  const rows: Row[] = [];
  for (let i = 1; i < close; i++) {
    const raw = lines[i]!;
    if (!raw.trim() || raw.trimStart().startsWith('#') || raw.trimEnd() === '...') continue;
    rows.push({ raw, trimmed: raw.trim(), indent: indentOf(raw), line: i + 1 });
  }
  if (!rows.length) return { ok: true, frontmatter: {} };
  if (rows[0]!.indent !== 0) return { ok: false, message: `line ${rows[0]!.line}: unexpected indentation` };
  const parsed = parseMap(rows, 0, 0);
  if (!parsed.ok) return { ok: false, message: parsed.error };
  return { ok: true, frontmatter: parsed.value };
}
