// The cursor a subscription keeps on disk: the key a subscription is filed under, the
// path its file lives at, and reading and writing it. A cursor is the server's own
// opaque string — never read or compared here — so the file holds nothing else.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { SKILL_SEGMENT } from './skills.ts';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

// The canonical JSON a subscription's key is hashed over: object keys sorted at every
// depth, no spaces, arrays in their order. An undefined property is left out, as
// JSON.stringify leaves it out.
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const obj = v as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

// The file name a subscription's cursor is kept under: the sha256 of its event name and
// arguments, canonical JSON so the order the person wrote the keys in does not matter.
// Both keys are always present; an omitted `arguments` is `{}`.
export function cursorKey(name: string, args: Record<string, unknown>): string {
  return createHash('sha256').update(canonicalJson({ arguments: args, name })).digest('hex');
}

// Where a subscription's cursor lives: `<dir>/events/<server>/<key>.json`. The server is
// the same segment-checked key a skill's id uses, so a key that fails the check never
// becomes a path — `cursorPath` throws rather than build one.
export function cursorPath(dir: string, server: string, key: string): string {
  if (!SKILL_SEGMENT.test(server)) throw new Error(`not a server key: ${server}`);
  return join(dir, 'events', server, `${key}.json`);
}

// A cursor as the file holds it: the string, `null` for `{ cursor: null }`, and
// `undefined` when there is no file or what is there does not parse to a cursor.
export function readCursor(file: string): string | null | undefined {
  let raw: string;
  try { raw = readFileSync(file, 'utf8'); } catch { return undefined; }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return undefined; }
  if (!isRecord(parsed)) return undefined;
  if (parsed.cursor === null) return null;
  return typeof parsed.cursor === 'string' ? parsed.cursor : undefined;
}

// Writes `{ cursor }` at `file`, making the directories on the way. The text goes to a
// file beside it and is renamed over it, so a reader never sees half a file.
export function writeCursor(file: string, cursor: string | null): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ cursor }));
  renameSync(tmp, file);
}
