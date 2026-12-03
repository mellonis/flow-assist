// The compatibility check over two wire artifacts: what a consumer pinned to an older
// `@flow-assist/wire` would break on. Additions are compatible (a new op, a new optional
// property, a wider enum, a loosened requirement); a removed or renamed property, a
// changed type, a newly required property and a shrunk enum are not. A breaking change is
// refused inside one wire version and belongs to a version bump.
//
// The walk is over the JSON Schema the artifact is, not over the zod source, so a consumer
// can run the same check against the schema it vendored.

/** Every breaking change from `before` to `after`, as readable lines; empty means compatible. */
export function breakingDiff(before: unknown, after: unknown): string[] {
  const out: string[] = [];
  walk(before, after, '#', out);
  return out;
}

// Annotations never break a consumer: adding or changing one is a patch, not a dialect move.
const ANNOTATIONS = new Set(['$schema', '$id', 'title', 'description', 'examples', 'default', 'deprecated', 'readOnly', 'writeOnly', '$comment', 'version']);
const HANDLED = new Set(['$defs', '$ref', 'type', 'const', 'enum', 'required', 'properties', 'additionalProperties', 'items', 'oneOf', 'anyOf', 'allOf']);

function walk(before: unknown, after: unknown, path: string, out: string[]): void {
  if (same(before, after)) return;
  if (isRecord(before) && isRecord(after)) { walkObject(before, after, path, out); return; }
  if (Array.isArray(before) && Array.isArray(after)) {
    for (const [i, item] of before.entries()) {
      if (!after.some((candidate) => same(candidate, item))) out.push(`${path}/${i}: item removed: ${show(item)}`);
    }
    return;
  }
  out.push(`${path}: changed from ${show(before)} to ${show(after)}`);
}

function walkObject(before: Record<string, unknown>, after: Record<string, unknown>, path: string, out: string[]): void {
  // Named schemas: a definition that disappears could still be referenced, so its removal
  // is reported even before the reference does.
  const defsBefore = isRecord(before.$defs) ? before.$defs : null;
  const defsAfter = isRecord(after.$defs) ? after.$defs : null;
  if (defsBefore) {
    for (const name of Object.keys(defsBefore)) {
      if (!defsAfter || !(name in defsAfter)) { out.push(`${path}/$defs/${name}: definition removed`); continue; }
      walk(defsBefore[name], defsAfter[name], `${path}/$defs/${name}`, out);
    }
  }

  if ('$ref' in before || '$ref' in after) {
    if (before.$ref !== after.$ref) out.push(`${path}/$ref: reference changed from ${show(before.$ref)} to ${show(after.$ref)}`);
  }

  // A type set only narrows when the schema stops accepting one it accepted.
  if ('type' in before || 'type' in after) {
    const accepted = typeSet(before.type);
    const still = typeSet(after.type);
    const lost = [...accepted].filter((t) => !still.has(t));
    if (lost.length) out.push(`${path}/type: no longer accepts ${lost.join(', ')}`);
  }

  if ('const' in after) {
    if (!('const' in before)) out.push(`${path}/const: value fixed to ${show(after.const)}`);
    else if (!same(before.const, after.const)) out.push(`${path}/const: changed from ${show(before.const)} to ${show(after.const)}`);
  }

  // An enum only breaks when a value a consumer may send or receive disappears.
  if ('enum' in after && Array.isArray(after.enum)) {
    if (!('enum' in before) || !Array.isArray(before.enum)) out.push(`${path}/enum: values restricted to ${show(after.enum)}`);
    else {
      const lost = before.enum.filter((value) => !(after.enum as unknown[]).some((candidate) => same(candidate, value)));
      if (lost.length) out.push(`${path}/enum: values removed: ${show(lost)}`);
    }
  }

  // `required` only tightens when a property becomes required.
  if ('required' in before || 'required' in after) {
    const was = stringList(before.required);
    const now = stringList(after.required);
    const tightened = now.filter((key) => !was.includes(key));
    if (tightened.length) out.push(`${path}/required: newly required: ${tightened.join(', ')}`);
  }

  if (isRecord(before.properties) || isRecord(after.properties)) {
    const was = isRecord(before.properties) ? before.properties : {};
    const now = isRecord(after.properties) ? after.properties : {};
    for (const key of Object.keys(was)) {
      if (!(key in now)) { out.push(`${path}/properties/${key}: property removed`); continue; }
      walk(was[key], now[key], `${path}/properties/${key}`, out);
    }
  }

  if ('additionalProperties' in before || 'additionalProperties' in after) {
    if (before.additionalProperties !== false && after.additionalProperties === false) {
      out.push(`${path}/additionalProperties: extra properties are now refused`);
    } else if (isRecord(before.additionalProperties) && isRecord(after.additionalProperties)) {
      walk(before.additionalProperties, after.additionalProperties, `${path}/additionalProperties`, out);
    }
  }

  if ('items' in before || 'items' in after) {
    if ('items' in before && !('items' in after)) {
      // A dropped item shape widens what is accepted.
    } else if (!('items' in before) && 'items' in after) {
      out.push(`${path}/items: item shape newly constrained`);
    } else {
      walk(before.items, after.items, `${path}/items`, out);
    }
  }

  // A union's variants are identified by their reference or their discriminant, never by
  // position: an op added at the front leaves every other one alone.
  for (const key of ['oneOf', 'anyOf'] as const) {
    if (Array.isArray(before[key]) || Array.isArray(after[key])) {
      walkVariants(Array.isArray(before[key]) ? before[key] : [], Array.isArray(after[key]) ? after[key] : [], `${path}/${key}`, out);
    }
  }

  if (Array.isArray(before.allOf) && Array.isArray(after.allOf)) {
    for (let i = 0; i < Math.min(before.allOf.length, after.allOf.length); i++) {
      walk(before.allOf[i], after.allOf[i], `${path}/allOf/${i}`, out);
    }
  }

  // A keyword the walk does not model: a change to it is breaking unless it is an annotation.
  for (const key of Object.keys(before)) {
    if (HANDLED.has(key) || ANNOTATIONS.has(key)) continue;
    if (!(key in after)) { out.push(`${path}/${key}: keyword removed`); continue; }
    walk(before[key], after[key], `${path}/${key}`, out);
  }
}

function walkVariants(before: unknown[], after: unknown[], path: string, out: string[]): void {
  const taken = new Set<number>();
  for (const variant of before) {
    const at = matchVariant(variant, after, taken);
    if (at < 0) { out.push(`${path}: variant removed: ${variantName(variant)}`); continue; }
    taken.add(at);
    walk(variant, after[at], `${path}/${variantName(variant)}`, out);
  }
}

function matchVariant(variant: unknown, candidates: unknown[], taken: Set<number>): number {
  const ref = referenceOf(variant);
  if (ref) {
    const at = candidates.findIndex((candidate, i) => !taken.has(i) && referenceOf(candidate) === ref);
    if (at >= 0) return at;
  }
  const discriminant = discriminantOf(variant);
  if (discriminant) {
    const at = candidates.findIndex((candidate, i) => !taken.has(i) && discriminantOf(candidate) === discriminant);
    if (at >= 0) return at;
  }
  return candidates.findIndex((candidate, i) => !taken.has(i) && same(candidate, variant));
}

function referenceOf(value: unknown): string | null {
  return isRecord(value) && typeof value.$ref === 'string' ? value.$ref : null;
}

// The value a union variant is told apart by: an op, a push kind, an event type.
function discriminantOf(value: unknown): string | null {
  if (!isRecord(value) || !isRecord(value.properties)) return null;
  for (const key of ['op', 'push', 'type', 'kind']) {
    const property = value.properties[key];
    if (isRecord(property) && typeof property.const === 'string') return `${key}:${property.const}`;
  }
  return null;
}

function variantName(value: unknown): string {
  return discriminantOf(value) ?? referenceOf(value) ?? show(value);
}

function typeSet(value: unknown): Set<string> {
  if (Array.isArray(value)) return new Set(value.filter((v): v is string => typeof v === 'string'));
  return typeof value === 'string' ? new Set([value]) : new Set();
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function show(value: unknown): string {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 120 ? `${text.slice(0, 119)}…` : text;
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(stable(a)) === JSON.stringify(stable(b));
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (isRecord(value)) return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
