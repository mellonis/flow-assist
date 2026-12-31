// `x-mcp-header` — a tool's `inputSchema` marks a property whose argument a modern server
// wants mirrored into an `Mcp-Param-<name>` header on `tools/call` (SEP-2243/SEP-3415).
// This module is the annotation walk and its constraints, the header value encoding and
// the header map a call sends: pure, no I/O, also used for an event's `inputSchema`.

// One annotated property: the header's own name (the annotation's value, without the
// `Mcp-Param-` prefix) and the path of property names leading to the argument's value
// (`repo.id` → `['repo', 'id']`).
export type ParamSpec = { header: string; path: string[] };

const HEADER_KEY = 'x-mcp-header';
// RFC 9110 token — the characters a header name may hold.
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const CONTROL = /[\u0000-\u001F\u007F]/;
// The largest integer a JSON argument mirrors exactly.
const MAX_SAFE = Number.MAX_SAFE_INTEGER;
// The walk goes through `properties` alone — `$ref` targets are not followed. An
// annotation under one of these has no single argument value to mirror: an array's items
// are many values, a map's values are keyed by the argument itself, a combinator picks
// one of several shapes. The walk never goes through them.
const NO_SINGLE_VALUE = ['items', 'additionalProperties', 'oneOf', 'anyOf', 'allOf'] as const;
// A value that begins with the encoding's own wrapper is encoded too, so a server can
// tell a literal `=?base64?…?=` string from an encoded one.
const SENTINEL = '=?base64?';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

// Whether any annotation sits inside this subtree, wherever it is nested.
function holdsHeader(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(holdsHeader);
  if (!isRecord(v)) return false;
  if (Object.hasOwn(v, HEADER_KEY)) return true;
  return Object.values(v).some(holdsHeader);
}

const typeName = (t: unknown): string =>
  t === undefined ? 'none' : typeof t === 'string' ? t : JSON.stringify(t) ?? String(t);

// The single accepted type a `type` mirrors, or undefined when it names none of them. A
// nullable type array (`['string', 'null']`) mirrors its one non-'null' member.
function mirroredType(t: unknown): 'string' | 'integer' | 'boolean' | undefined {
  const accepted = (v: unknown): v is 'string' | 'integer' | 'boolean' => v === 'string' || v === 'integer' || v === 'boolean';
  if (accepted(t)) return t;
  if (!Array.isArray(t)) return undefined;
  const nonNull = t.filter((v) => v !== 'null');
  return nonNull.length === 1 && accepted(nonNull[0]) ? nonNull[0] : undefined;
}

type Checked = { ok: true; spec: ParamSpec } | { ok: false; reason: string };

// One property's annotation against the constraints SEP-2243/SEP-3415 put on it. `seen`
// maps a lower-cased header name to the spelling already taken by another annotation.
function checkAnnotation(prop: Record<string, unknown>, path: string[], seen: Map<string, string>): Checked {
  const raw = prop[HEADER_KEY];
  if (typeof raw !== 'string') return { ok: false, reason: 'not a token' };
  if (raw === '') return { ok: false, reason: 'empty' };
  if (CONTROL.test(raw)) return { ok: false, reason: 'a control character' };
  if (!TOKEN.test(raw)) return { ok: false, reason: 'not a token' };
  const lower = raw.toLowerCase();
  const other = seen.get(lower);
  if (other !== undefined) return { ok: false, reason: `duplicate of «${other}»` };
  const type = mirroredType(prop.type);
  if (type === undefined)
    return { ok: false, reason: `type ${typeName(prop.type)} is not mirrored; only string, integer and boolean are` };
  if (type === 'integer') {
    for (const bound of [prop.minimum, prop.maximum]) {
      if (typeof bound === 'number' && Math.abs(bound) > MAX_SAFE)
        return { ok: false, reason: 'an unsafe integer range' };
    }
  }
  seen.set(lower, raw);
  return { ok: true, spec: { header: raw, path } };
}

// The annotated properties of one `inputSchema`, or the first reason the schema breaks
// the annotation's constraints. A schema with no annotation is `{ ok: true, params: [] }`.
// Only `properties` is walked: the root schema describes the whole arguments object, not
// a property, so an `x-mcp-header` written there is ignored, and `$ref` targets are not
// followed.
export function toolParams(schema: Record<string, unknown> | undefined): { ok: true; params: ParamSpec[] } | { ok: false; reason: string } {
  const params: ParamSpec[] = [];
  if (!isRecord(schema)) return { ok: true, params };
  const seen = new Map<string, string>();
  const walk = (node: Record<string, unknown>, path: string[]): string | undefined => {
    for (const key of NO_SINGLE_VALUE) {
      if (Object.hasOwn(node, key) && holdsHeader(node[key])) return 'inside an array or a schema combinator';
    }
    const properties = node.properties;
    if (!isRecord(properties)) return undefined;
    for (const [name, raw] of Object.entries(properties)) {
      if (!isRecord(raw)) continue;
      const at = [...path, name];
      if (Object.hasOwn(raw, HEADER_KEY)) {
        const checked = checkAnnotation(raw, at, seen);
        if (!checked.ok) return checked.reason;
        params.push(checked.spec);
      }
      const deeper = walk(raw, at);
      if (deeper) return deeper;
    }
    return undefined;
  };
  const reason = walk(schema, []);
  return reason ? { ok: false, reason } : { ok: true, params };
}

// A header value: an integer in decimal, a boolean as `true`/`false`, a string as it is —
// unless it is non-ASCII, holds a control character, starts or ends with a space or a
// tab, or begins with the encoding's sentinel, when it is `=?base64?<base64>?=`.
export function encodeHeaderValue(v: string | number | boolean): string {
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  const plain = /^[\x20-\x7E]*$/.test(v) && !/^[ \t]|[ \t]$/.test(v) && !v.startsWith(SENTINEL);
  return plain ? v : `${SENTINEL}${Buffer.from(v, 'utf8').toString('base64')}?=`;
}

// The `Mcp-Param-*` headers for one call: each annotated property whose argument is
// present and a string, number or boolean. An absent (or non-scalar) argument sends none.
export function paramHeaders(params: readonly ParamSpec[], args: Record<string, unknown>): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const spec of params) {
    let v: unknown = args;
    for (const key of spec.path) {
      if (!isRecord(v) || !Object.hasOwn(v, key)) { v = undefined; break; }
      v = v[key];
    }
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
      headers[`Mcp-Param-${spec.header}`] = encodeHeaderValue(v);
  }
  return headers;
}

// Whether an error is the server's HeaderMismatch: an `Error` with the JSON-RPC code —
// both -32020 (the code the SEPs agree on) and -32001, which some servers still send.
export function isHeaderMismatch(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { code?: unknown }).code;
  return code === -32020 || code === -32001;
}
