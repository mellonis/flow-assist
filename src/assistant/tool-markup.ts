// Tool-call markup a model writes as TEXT when it means to call a tool and the call
// does not come out as one. One detector for every place it matters: a compaction's
// summary (./compaction.ts) and an answer that holds a call written as text
// (./agent.ts), which is asked for again as a real call.
//
// The shapes: DeepSeek's DSML (`<｜DSML｜function_calls>…`, the bar is U+FF5C), `<tool_call>`,
// `<function_calls>` and a bare `<invoke …>`. A block with no closing tag runs to the
// end of the text — a cut-off call is still a call. And a NAMELESS call: a tool's
// arguments written as text with no name at all (below), where the name is read from
// the shape.
const OPEN = /<(?:｜DSML｜)?(function_calls|tool_calls?|invoke)\b[^>]*>/;
// A stray DSML-family token: `<｜DSML｜…>`, `</｜DSML｜…>`, `<｜tool▁calls▁begin｜>`.
const STRAY = /<\/?｜[^<>\n]*>/g;

// Code is never markup: a fenced block or an inline span that shows the tags — an
// answer or a handoff about this very detector — is set aside before looking, and put
// back as it was. A placeholder is a run of private-use characters no model writes.
const CODE = /```[^]*?(?:```|$)|`[^`\n]+`/g;
function masked(text: string): { text: string; restore: (s: string) => string } {
  const kept: string[] = [];
  const out = text.replace(CODE, (m) => `\uE000${kept.push(m) - 1}\uE001`);
  return { text: out, restore: (s) => s.replace(/\uE000(\d+)\uE001/g, (_, i) => kept[Number(i)]!) };
}

export function hasToolMarkup(text: string): boolean {
  const t = masked(text).text;
  return OPEN.test(t) || /<\/?｜[^<>\n]*>/.test(t) || shapeSpans(t).length > 0;
}

export function stripToolMarkup(text: string): string {
  const m0 = masked(text);
  return m0.restore(stripMasked(m0.text));
}

function stripMasked(text: string): string {
  let out = text;
  for (;;) {
    const m = OPEN.exec(out);
    if (!m) break;
    const close = new RegExp(`</(?:｜DSML｜)?${m[1]}>`);
    const rest = out.slice(m.index + m[0].length);
    const c = close.exec(rest);
    const end = c ? m.index + m[0].length + c.index + c[0].length : out.length;
    out = out.slice(0, m.index) + out.slice(end);
  }
  out = out.replace(STRAY, '');
  // A nameless call goes wherever it stands, wrapping parens and all, in one pass
  // (a second span never rides a shifted index).
  const spans = shapeSpans(out);
  for (let i = spans.length - 1; i >= 0; i--) out = out.slice(0, spans[i]!.start) + out.slice(spans[i]!.end);
  return out.replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n').trim();
}

// The tool names the markup names: `<invoke name="x">` (either family) and the
// `"name": "x"` of a `<tool_call>` body — plus the name a nameless call's shape claims
// (below), which the markup never writes.
export function markupToolNames(raw: string): string[] {
  const text = masked(raw).text;
  const names = new Set<string>();
  for (const m of text.matchAll(/<(?:｜DSML｜)?invoke\b[^>]*\bname\s*=\s*"([^"]+)"/g)) names.add(m[1]!);
  for (const m of text.matchAll(/<tool_calls?>\s*\{[^]*?"name"\s*:\s*"([^"]+)"/g)) names.add(m[1]!);
  for (const span of shapeSpans(text)) names.add(span.name);
  return [...names];
}

// The names only a shape claims — the host's own reading, never a name the markup
// writes (`markupToolNames` holds both). The distinction is what a corrective line
// reports right: a name the model wrote that does not exist is the model's mistake, a
// claimed name this run does not offer is merely not HERE.
export function claimedToolNames(raw: string): string[] {
  return [...new Set(shapeSpans(masked(raw).text).map((s) => s.name))];
}

// A NAMELESS call — a tool's ARGUMENTS written as text, with nothing naming the tool.
// The name comes from the shape, and one shape is claimed here: a shape NEAR
// `ask_user`'s arguments (./ask.ts) — `questions: [{ question, options?: [{label,…}],
// header? }]` — a deliberate SUPERSET of that tool's schema (there 1–4 questions, here
// any non-empty list; there options required and 2–4, here optional; the label rules
// there, none here), so a truncated or off-schema broken call still recovers. The claim
// never runs the tool — its only act is the re-ask — and the runner's own refusal
// (`ask_user`'s argument check) is an ordinary result. A bare
// `{command: …}` is NOT unique — a shell tool of any name takes a command — so no name
// is ever read from a shape that is not unique, and a second claim is written here only
// once its shape is shown to be one tool's alone.
//
// The claim, exactly: the value is an object whose only key is `questions`, a non-empty
// array of items; each item is an object whose keys are within {question, options,
// header, multiSelect} — `question` a non-empty string, `header` a string or absent,
// `multiSelect` a boolean or absent — and whose `options`, when present, is an array of
// objects whose keys are within {label, description} with `label` a non-empty string.
const SHAPE_NAME = 'ask_user';
const ITEM_KEYS = new Set(['question', 'options', 'header', 'multiSelect']);
const OPTION_KEYS = new Set(['label', 'description']);

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

function shapeName(v: Record<string, unknown>): string | null {
  const keys = Object.keys(v);
  if (keys.length !== 1 || keys[0] !== 'questions') return null;
  const qs = v.questions;
  if (!Array.isArray(qs) || qs.length === 0) return null;
  for (const q of qs) {
    if (!isRecord(q)) return null;
    for (const k of Object.keys(q)) if (!ITEM_KEYS.has(k)) return null;
    if (typeof q.question !== 'string' || !q.question.trim()) return null;
    if (q.header !== undefined && typeof q.header !== 'string') return null;
    if (q.multiSelect !== undefined && typeof q.multiSelect !== 'boolean') return null;
    if (q.options !== undefined) {
      if (!Array.isArray(q.options)) return null;
      for (const o of q.options) {
        if (!isRecord(o)) return null;
        for (const k of Object.keys(o)) if (!OPTION_KEYS.has(k)) return null;
        if (typeof o.label !== 'string' || !o.label.trim()) return null;
      }
    }
  }
  return SHAPE_NAME;
}

// The value such a blob stands for. JSON first as written; a model's broken spelling
// quotes no keys, so a bare-key object literal counts too. Anything else fails here and
// is never claimed.
function parseArgsLiteral(src: string): Record<string, unknown> | null {
  const read = (s: string): Record<string, unknown> | null => {
    try {
      const v = JSON.parse(s) as unknown;
      return isRecord(v) ? v : null;
    } catch { return null; }
  };
  const direct = read(src);
  if (direct) return direct;
  return read(quoteKeys(src));
}

// Keys quoted where a parser reads a key and nowhere else. A rewrite across the whole
// text would quote inside string values (`"Hi, there: x"`, `"root { ident: x }"`) and
// drop the very blob this reading exists for; this one steps through the text with its
// strings and escapes and quotes an identifier only after `{` or `,`, before its `:`.
function quoteKeys(src: string): string {
  let out = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === '"') {
      const end = stringEnd(src, i);
      out += src.slice(i, end);
      i = end - 1;
      continue;
    }
    if (c === '{' || c === ',') {
      out += c;
      let j = i + 1;
      while (j < src.length && /\s/.test(src[j]!)) j++;
      let k = j;
      if (/[A-Za-z_$]/.test(src[j] ?? '')) {
        k = j + 1;
        while (k < src.length && /[A-Za-z0-9_$]/.test(src[k]!)) k++;
      }
      let m = k;
      while (m < src.length && /\s/.test(src[m]!)) m++;
      if (k > j && src[m] === ':') {
        out += src.slice(i + 1, j) + '"' + src.slice(j, k) + '"' + src.slice(k, m + 1);
        i = m;
      }
      continue;
    }
    out += c;
  }
  return out;
}

// The end of the quoted string that opens at `open` (exclusive), escapes counted — or
// the text's end where the string never closes.
function stringEnd(text: string, open: number): number {
  for (let j = open + 1; j < text.length; j++) {
    if (text[j] === '\\') j++;
    else if (text[j] === '"') return j + 1;
  }
  return text.length;
}

// The end of the object that opens at `open`, braces and quoted strings counted
// (-1 when it never closes — a cut-off blob is no blob, since only a whole one can be
// read as arguments).
function matchObject(text: string, open: number): number {
  let depth = 0; let inStr = false; let esc = false;
  for (let j = open; j < text.length; j++) {
    const c = text[j]!;
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return j;
  }
  return -1;
}
// The end of the paren run that opens at `open`, quoted strings counted — a string's
// own parens are not skippable punctuation (-1 when it never closes).
function matchParen(text: string, open: number): number {
  let depth = 0; let inStr = false; let esc = false;
  for (let j = open; j < text.length; j++) {
    const c = text[j]!;
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return j;
  }
  return -1;
}

// Every span of masked text a nameless call stands in — the wrapping parens included —
// with the tool its shape claims. A read object ends the walk through its interior, so
// a `questions` object inside a bigger literal is not a call, and a blob inside a blob
// is not two claims. The whole text counts as one candidate too, unwrapped of its
// parens and with an object body taken as an object literal — `({questions:…})`,
// `((questions:…))`, `(questions:…)` are the same broken call under the model's
// wrappings.
function shapeSpans(text: string): Array<{ start: number; end: number; name: string }> {
  const spans: Array<{ start: number; end: number; name: string }> = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{') continue;
    const end = matchObject(text, i);
    if (end < 0) continue;
    const obj = parseArgsLiteral(text.slice(i, end + 1));
    if (obj) {
      const name = shapeName(obj);
      if (name) {
        let s = i; let e = end + 1;
        while (text[s - 1] === '(' && text[e] === ')') { s -= 1; e += 1; }
        spans.push({ start: s, end: e, name });
      }
      i = end; // read whole as arguments or not, an object's interior is not mined
    }
  }
  const whole = wholeSpan(text);
  if (whole && !spans.some((x) => x.start < whole.end && whole.start < x.end)) spans.push(whole);
  return spans.sort((a, b) => a.start - b.start);
}

function wholeSpan(text: string): { start: number; end: number; name: string } | null {
  let s = 0; let e = text.length;
  while (s < e && /\s/.test(text[s]!)) s++;
  while (e > s && /\s/.test(text[e - 1]!)) e--;
  // The span taken out is the trimmed run whole — wrapping parens included; `a`..`b`
  // walks inside them.
  let a = s; let b = e;
  for (;;) {
    while (a < b && /\s/.test(text[a]!)) a++;
    while (b > a && /\s/.test(text[b - 1]!)) b--;
    if (text[a] === '(' && matchParen(text, a) === b - 1) { a += 1; b -= 1; continue; }
    break;
  }
  const body = text.slice(a, b);
  for (const src of [body, body[0] === '{' ? '' : `{${body}}`]) {
    if (!src) continue;
    const name = shapeName(parseArgsLiteral(src) ?? {});
    if (name) return { start: s, end: e, name };
  }
  return null;
}
