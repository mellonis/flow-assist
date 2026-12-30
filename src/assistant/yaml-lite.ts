// A YAML subset reader for the pipeline and schedule files: block mappings, block
// sequences and scalar values, nested by indentation, with one-line flow sequences
// and flow mappings (`[a, b]`, `{k: v}`) in any scalar position. The reader walks
// the lines once with an indentation stack; every refusal names the line it was
// found on as `line N: what`. A document whose first non-space character is `{` or
// `[` is read as JSON.

export type YamlParsed = { ok: true; value: unknown } | { ok: false; error: string };

export function parseYaml(text: string): YamlParsed {
  try {
    return { ok: true, value: parseDocument(text) };
  } catch (e) {
    if (e instanceof YamlFail) return { ok: false, error: bad(e.line, e.what) };
    const what = e instanceof Error ? e.message : String(e);
    return { ok: false, error: bad(1, what) };
  }
}

function bad(line: number, what: string): string {
  return `line ${line}: ${what}`;
}

class YamlFail extends Error {
  readonly line: number;
  readonly what: string;

  constructor(line: number, what: string) {
    super(what);
    this.line = line;
    this.what = what;
  }
}

type Line = { n: number; indent: number; text: string };

const NUMBER = /^[+-]?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/;

function parseDocument(input: string): unknown {
  const doc = input.startsWith('\uFEFF') ? input.slice(1) : input;
  const head = doc.trimStart();
  if (head.startsWith('{') || head.startsWith('[')) return parseJson(doc);
  const lines = readLines(doc);
  if (lines.length === 0) return null;
  const rootIndent = lines[0]!.indent;
  const root = parseBlock(lines, 0, rootIndent);
  if (root.next < lines.length) {
    const extra = lines[root.next]!;
    if (extra.indent > rootIndent) throw new YamlFail(extra.n, 'a line indented deeper than its parent allows');
    throw new YamlFail(extra.n, 'a line is indented less than the block that holds it');
  }
  return root.value;
}

function parseJson(doc: string): unknown {
  try {
    return JSON.parse(doc);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    throw new YamlFail(jsonErrorLine(doc, message), `JSON: ${message}`);
  }
}

// JSON.parse reports a character position when it can; the line is counted from it.
function jsonErrorLine(doc: string, message: string): number {
  const at = /position (\d+)/.exec(message);
  if (!at) return 1;
  const pos = Math.min(Number(at[1]), doc.length);
  return doc.slice(0, pos).split('\n').length;
}

// Splits the document into the lines that carry content: a blank or comment-only
// line is skipped, a tab in the indentation is refused, and the trailing comment is
// cut outside quoted strings.
function readLines(doc: string): Line[] {
  const lines: Line[] = [];
  const raw = doc.split('\n');
  for (let idx = 0; idx < raw.length; idx++) {
    const n = idx + 1;
    let row = raw[idx]!;
    if (row.endsWith('\r')) row = row.slice(0, -1);
    const lead = /^[ \t]*/.exec(row)![0];
    const body = row.slice(lead.length);
    if (body.trim() === '') continue;
    if (lead.includes('\t')) throw new YamlFail(n, 'a tab in the indentation');
    const text = stripComment(body).trimEnd();
    if (text === '') continue;
    if (text === '---' || text === '...') throw new YamlFail(n, 'document markers (--- and ...) are not supported');
    lines.push({ n, indent: lead.length, text });
  }
  return lines;
}

// Cuts a `#` comment to the end of the line. A quote opens a quoted scalar only at
// the start of a scalar (the start of the line, after `- `, or after `: `), so a
// `#` inside quotes is kept and an apostrophe inside a plain word is not a quote.
function stripComment(text: string): string {
  let quote: '"' | "'" | null = null;
  let scalarStart = true;
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (quote === '"') {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '"') {
        quote = null;
        scalarStart = false;
      }
      i++;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        if (text[i + 1] === "'") {
          i += 2;
          continue;
        }
        quote = null;
        scalarStart = false;
      }
      i++;
      continue;
    }
    if (ch === '#' && (i === 0 || text[i - 1] === ' ' || text[i - 1] === '\t')) return text.slice(0, i);
    if (scalarStart && (ch === '"' || ch === "'")) {
      quote = ch;
      scalarStart = false;
      i++;
      continue;
    }
    if (ch === '[' || ch === '{' || ch === ',') {
      scalarStart = true;
      i++;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      i++;
      continue;
    }
    if (scalarStart && ch === '-') {
      i++;
      continue;
    }
    if (ch === ':') {
      scalarStart = isGap(text[i + 1]);
      i++;
      continue;
    }
    scalarStart = false;
    i++;
  }
  return text;
}

function parseBlock(lines: Line[], at: number, indent: number): { value: unknown; next: number } {
  const line = lines[at]!;
  if (isSeqItem(line.text)) return parseSeq(lines, at, indent);
  if (findKeySeparator(line.text) >= 0) return parseMap(lines, at, indent);
  return { value: parseScalar(line.text, line.n), next: at + 1 };
}

// `first` is a sequence item's inline mapping entry: it stands at `indent` on the
// same line as its dash and is read before the lines that follow.
function parseMap(
  lines: Line[],
  at: number,
  indent: number,
  first?: { n: number; text: string },
): { value: Record<string, unknown>; next: number } {
  const entries = new Map<string, unknown>();
  let i = at;
  let pending = first;
  while (true) {
    let n: number;
    let text: string;
    if (pending) {
      n = pending.n;
      text = pending.text;
      pending = undefined;
    } else {
      if (i >= lines.length) break;
      const line = lines[i]!;
      if (line.indent < indent) break;
      if (line.indent > indent) throw new YamlFail(line.n, 'a line indented deeper than its parent allows');
      if (isSeqItem(line.text)) throw new YamlFail(line.n, 'a sequence item where a mapping key was expected');
      n = line.n;
      text = line.text;
      i++;
    }
    refuseIndicators(text, n);
    const { key, rest } = splitKey(text, n);
    if (entries.has(key)) throw new YamlFail(n, `a duplicate key "${key}"`);
    let value: unknown;
    if (rest === '') {
      if (i < lines.length && lines[i]!.indent > indent) {
        const child = parseBlock(lines, i, lines[i]!.indent);
        value = child.value;
        i = child.next;
      } else {
        value = null;
      }
    } else {
      value = parseScalar(rest, n);
    }
    entries.set(key, value);
  }
  return { value: Object.fromEntries(entries), next: i };
}

// `first` is a sequence item that starts with its own dash (`- - a`): it stands at
// `indent` on the same line as the outer dash and is read before the lines that
// follow.
function parseSeq(
  lines: Line[],
  at: number,
  indent: number,
  first?: { n: number; text: string },
): { value: unknown[]; next: number } {
  const items: unknown[] = [];
  let i = at;
  let pending = first;
  while (true) {
    let n: number;
    let text: string;
    if (pending) {
      n = pending.n;
      text = pending.text;
      pending = undefined;
    } else {
      if (i >= lines.length) break;
      const line = lines[i]!;
      if (line.indent < indent) break;
      if (line.indent > indent) throw new YamlFail(line.n, 'a line indented deeper than its parent allows');
      if (!isSeqItem(line.text)) throw new YamlFail(line.n, 'a mapping key where a sequence item was expected');
      n = line.n;
      text = line.text;
      i++;
    }
    const afterDash = text.slice(1);
    const body = afterDash.trimStart();
    if (body === '') {
      if (i < lines.length && lines[i]!.indent > indent) {
        const child = parseBlock(lines, i, lines[i]!.indent);
        items.push(child.value);
        i = child.next;
      } else {
        items.push(null);
      }
      continue;
    }
    const contentIndent = indent + 1 + (afterDash.length - body.length);
    if (isSeqItem(body)) {
      const child = parseSeq(lines, i, contentIndent, { n, text: body });
      items.push(child.value);
      i = child.next;
      continue;
    }
    if (findKeySeparator(body) >= 0) {
      const child = parseMap(lines, i, contentIndent, { n, text: body });
      items.push(child.value);
      i = child.next;
      continue;
    }
    items.push(parseScalar(body, n));
    if (i < lines.length && lines[i]!.indent > indent) {
      throw new YamlFail(lines[i]!.n, 'a line indented deeper than its parent allows');
    }
  }
  return { value: items, next: i };
}

function splitKey(text: string, n: number): { key: string; rest: string } {
  const sep = findKeySeparator(text);
  if (sep < 0) throw new YamlFail(n, 'a mapping key was expected');
  const rawKey = text.slice(0, sep).trimEnd();
  const rest = text.slice(sep + 1).trim();
  const key = isQuoted(rawKey) ? readQuoted(rawKey, n) : rawKey;
  if (key === '') throw new YamlFail(n, 'a mapping key is empty');
  return { key, rest };
}

// The index of the `:` that separates a key from its value, or -1 for a line that
// holds no mapping entry. A plain key ends at a `:` followed by a gap, so a colon
// inside a plain key or value (`http://…`, `12:30`) is kept.
function findKeySeparator(text: string): number {
  // A flow collection is one scalar, so a `:` inside it never separates a block key.
  if (text[0] === '{' || text[0] === '[') return -1;
  if (isQuoted(text)) {
    const end = endOfQuoted(text, 0);
    if (end < 0) return -1;
    return text[end + 1] === ':' && isGap(text[end + 2]) ? end + 1 : -1;
  }
  for (let i = 0; i < text.length; i++) {
    if (text[i] === ':' && isGap(text[i + 1])) return i;
  }
  return -1;
}

function parseScalar(text: string, n: number): unknown {
  const value = text.trim();
  if (value === '') return null;
  refuseIndicators(value, n);
  if (isQuoted(value)) return readQuoted(value, n);
  if (value[0] === '[' || value[0] === '{') {
    const flow = parseFlow(value, 0, n);
    if (skipSpaces(value, flow.end) < value.length) throw new YamlFail(n, 'text follows a flow collection');
    return flow.value;
  }
  return typeScalar(value);
}

function typeScalar(value: string): unknown {
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value === 'null' || value === '~') return null;
  if (NUMBER.test(value)) return Number(value);
  return value;
}

type Flow = { value: unknown; end: number };
type FlowItem = { value: unknown; next: number };

// A flow sequence (`[a, b]`) or flow mapping (`{a: 1}`) written on one line. `start`
// is the index of the opening bracket; `end` is the index just past the closing one.
// An item is a scalar or a nested flow collection, and `[]`/`{}` are empty.
function parseFlow(text: string, start: number, n: number): Flow {
  const close = text[start] === '[' ? ']' : '}';
  const mapping = text[start] === '{';
  const kind = mapping ? 'mapping' : 'sequence';
  let i = skipSpaces(text, start + 1);
  if (text[i] === close) return { value: mapping ? {} : [], end: i + 1 };
  if (mapping) {
    const entries = new Map<string, unknown>();
    while (true) {
      i = skipSpaces(text, i);
      if (i >= text.length) throw new YamlFail(n, `an unterminated flow ${kind}`);
      const key = readFlowKey(text, i, n);
      i = skipSpaces(text, key.next);
      if (text[i] !== ':') throw new YamlFail(n, 'a flow mapping entry needs a key: value');
      i = skipSpaces(text, i + 1);
      let value: unknown = null;
      if (i < text.length && text[i] !== ',' && text[i] !== close) {
        const item = readFlowItem(text, i, n);
        value = item.value;
        i = item.next;
      }
      if (entries.has(key.key)) throw new YamlFail(n, `a duplicate key "${key.key}"`);
      entries.set(key.key, value);
      i = skipSpaces(text, i);
      if (i >= text.length) throw new YamlFail(n, `an unterminated flow ${kind}`);
      if (text[i] === ',') {
        i++;
        continue;
      }
      if (text[i] === close) return { value: Object.fromEntries(entries), end: i + 1 };
      throw new YamlFail(n, `a flow ${kind} expects "," or "${close}"`);
    }
  }
  const items: unknown[] = [];
  while (true) {
    i = skipSpaces(text, i);
    if (i >= text.length) throw new YamlFail(n, `an unterminated flow ${kind}`);
    const item = readFlowItem(text, i, n);
    items.push(item.value);
    i = skipSpaces(text, item.next);
    if (i >= text.length) throw new YamlFail(n, `an unterminated flow ${kind}`);
    if (text[i] === ',') {
      i++;
      continue;
    }
    if (text[i] === close) return { value: items, end: i + 1 };
    throw new YamlFail(n, `a flow ${kind} expects "," or "${close}"`);
  }
}

function readFlowKey(text: string, start: number, n: number): { key: string; next: number } {
  const ch = text[start]!;
  if (isQuoted(ch)) {
    const end = endOfQuoted(text, start);
    if (end < 0) throw new YamlFail(n, 'an unterminated quoted string');
    return { key: readQuoted(text.slice(start, end + 1), n), next: end + 1 };
  }
  let i = start;
  while (i < text.length && text[i] !== ':' && text[i] !== ',' && text[i] !== '}') i++;
  const key = text.slice(start, i).trim();
  if (key === '') throw new YamlFail(n, 'a flow mapping key is empty');
  refuseIndicators(key, n);
  return { key, next: i };
}

function readFlowItem(text: string, start: number, n: number): FlowItem {
  const ch = text[start]!;
  if (ch === ']' || ch === '}' || ch === ',') throw new YamlFail(n, 'an empty item in a flow collection');
  if (ch === '[' || ch === '{') {
    const flow = parseFlow(text, start, n);
    return { value: flow.value, next: flow.end };
  }
  if (isQuoted(ch)) {
    const end = endOfQuoted(text, start);
    if (end < 0) throw new YamlFail(n, 'an unterminated quoted string');
    return { value: readQuoted(text.slice(start, end + 1), n), next: end + 1 };
  }
  let i = start;
  while (i < text.length && text[i] !== ',' && text[i] !== ']' && text[i] !== '}') i++;
  const token = text.slice(start, i).trim();
  if (token === '') throw new YamlFail(n, 'an empty item in a flow collection');
  refuseIndicators(token, n);
  return { value: typeScalar(token), next: i };
}

function skipSpaces(text: string, from: number): number {
  let i = from;
  while (text[i] === ' ' || text[i] === '\t') i++;
  return i;
}

function refuseIndicators(text: string, n: number): void {
  const first = text[0];
  if (first === '|' || first === '>') throw new YamlFail(n, 'block scalars (| and >) are not supported');
  if (first === '&' || first === '*') throw new YamlFail(n, 'anchors and aliases (& and *) are not supported');
}

function readQuoted(text: string, n: number): string {
  const end = endOfQuoted(text, 0);
  if (end < 0) throw new YamlFail(n, 'an unterminated quoted string');
  if (end !== text.length - 1) throw new YamlFail(n, 'text follows a quoted string');
  const inner = text.slice(1, -1);
  return text[0] === "'" ? inner.replaceAll("''", "'") : unescapeDouble(inner);
}

// The index of the closing quote, or -1 when the string runs off the line.
function endOfQuoted(text: string, start: number): number {
  const quote = text[start];
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i]!;
    if (quote === '"') {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '"') return i;
      i++;
      continue;
    }
    if (ch === "'") {
      if (text[i + 1] === "'") {
        i += 2;
        continue;
      }
      return i;
    }
    i++;
  }
  return -1;
}

function unescapeDouble(inner: string): string {
  let out = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const esc = inner[++i];
    if (esc === undefined) {
      out += '\\';
      break;
    }
    switch (esc) {
      case 'n':
        out += '\n';
        break;
      case 't':
        out += '\t';
        break;
      case 'r':
        out += '\r';
        break;
      case 'b':
        out += '\b';
        break;
      case 'f':
        out += '\f';
        break;
      case '0':
        out += '\0';
        break;
      case 'u': {
        const hex = inner.slice(i + 1, i + 5);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(Number.parseInt(hex, 16));
          i += 4;
        } else {
          out += 'u';
        }
        break;
      }
      case 'x': {
        const hex = inner.slice(i + 1, i + 3);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          out += String.fromCharCode(Number.parseInt(hex, 16));
          i += 2;
        } else {
          out += 'x';
        }
        break;
      }
      default:
        out += esc;
    }
  }
  return out;
}

function isSeqItem(text: string): boolean {
  return /^-(?:\s|$)/.test(text);
}

function isQuoted(text: string): boolean {
  return text[0] === '"' || text[0] === "'";
}

function isGap(ch: string | undefined): boolean {
  return ch === undefined || ch === ' ' || ch === '\t';
}
