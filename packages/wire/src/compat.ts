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

// Keywords that constrain a value, and so break when they are added or strengthened. A
// keyword dropped or widened accepts more than before and is compatible.
const RESTRICTIONS = new Set([
  'pattern', 'format', 'multipleOf',
  'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum',
  'minItems', 'maxItems', 'minContains', 'maxContains', 'uniqueItems',
  'minProperties', 'maxProperties', 'propertyNames', 'prefixItems', 'not', 'contains',
  'dependentRequired', 'dependentSchemas',
]);
// A lower bound that grows, and an upper bound that shrinks, refuse values the old
// schema allowed; the opposite direction only widens.
const LOWER_BOUNDS = new Set(['minLength', 'minItems', 'minContains', 'minimum', 'exclusiveMinimum', 'minProperties']);
const UPPER_BOUNDS = new Set(['maxLength', 'maxItems', 'maxContains', 'maximum', 'exclusiveMaximum', 'maxProperties']);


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

  if ('$ref' in after && before.$ref !== after.$ref) {
    if (!('$ref' in before)) out.push(`${path}/$ref: reference added: ${show(after.$ref)}`);
    else out.push(`${path}/$ref: reference changed from ${show(before.$ref)} to ${show(after.$ref)}`);
  }

  // A type only narrows when it is added where the schema accepted any, or stops
  // accepting one it accepted. A dropped type is a widening.
  if ('type' in after) {
    if (!('type' in before)) out.push(`${path}/type: type added: ${show(after.type)}`);
    else {
      const accepted = typeSet(before.type);
      const still = typeSet(after.type);
      const lost = [...accepted].filter((t) => !still.has(t));
      if (lost.length) out.push(`${path}/type: no longer accepts ${lost.join(', ')}`);
    }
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

  if ('additionalProperties' in after) {
    if (after.additionalProperties === false && before.additionalProperties !== false) {
      out.push(`${path}/additionalProperties: extra properties are now refused`);
    } else if (isRecord(after.additionalProperties) && !isRecord(before.additionalProperties) && before.additionalProperties !== false) {
      out.push(`${path}/additionalProperties: shape newly constrained`);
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
  // position: an op added at the front leaves every other one alone. A union that appears
  // where the schema was open narrows what it accepts.
  for (const key of ['oneOf', 'anyOf'] as const) {
    const had = Array.isArray(before[key]);
    const has = Array.isArray(after[key]);
    if (!had && has) out.push(`${path}/${key}: union newly constrained`);
    if (had || has) {
      walkVariants(had ? (before[key] as unknown[]) : [], has ? (after[key] as unknown[]) : [], `${path}/${key}`, out);
    }
  }

  if (Array.isArray(after.allOf)) {
    if (!Array.isArray(before.allOf)) out.push(`${path}/allOf: constraints added`);
    else {
      for (let i = 0; i < Math.min(before.allOf.length, after.allOf.length); i++) {
        walk(before.allOf[i], after.allOf[i], `${path}/allOf/${i}`, out);
      }
    }
  }

  // A keyword the walk does not model: adding one restricts, dropping one widens, and a
  // keyword that constrains a value breaks when it is strengthened. Annotations never do.
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    if (HANDLED.has(key) || ANNOTATIONS.has(key)) continue;
    if (!(key in before)) { out.push(`${path}/${key}: restriction added: ${show(after[key])}`); continue; }
    if (!(key in after)) continue;
    if (RESTRICTIONS.has(key)) walkRestriction(before[key], after[key], key, `${path}/${key}`, out);
    else walk(before[key], after[key], `${path}/${key}`, out);
  }
}

// How a restriction keyword moved: a bound that tightens or a constraint that changes
// breaks; a bound that loosens accepts more than before.
function walkRestriction(before: unknown, after: unknown, keyword: string, path: string, out: string[]): void {
  if (same(before, after)) return;
  if (LOWER_BOUNDS.has(keyword) || UPPER_BOUNDS.has(keyword)) {
    if (typeof before !== 'number' || typeof after !== 'number') {
      out.push(`${path}: restriction changed from ${show(before)} to ${show(after)}`);
      return;
    }
    const tightened = LOWER_BOUNDS.has(keyword) ? after > before : after < before;
    if (tightened) out.push(`${path}: tightened from ${before} to ${after}`);
    return;
  }
  if (keyword === 'uniqueItems') {
    if (before !== true && after === true) out.push(`${path}: tightened from ${show(before)} to true`);
    return;
  }
  if (keyword === 'propertyNames' || keyword === 'contains') {
    walk(before, after, path, out);
    return;
  }
  if (keyword === 'prefixItems') {
    const was = Array.isArray(before) ? before : [];
    const now = Array.isArray(after) ? after : [];
    if (now.length > was.length) out.push(`${path}: ${now.length - was.length} more item(s) constrained`);
    for (let i = 0; i < Math.min(was.length, now.length); i++) walk(was[i], now[i], `${path}/${i}`, out);
    return;
  }
  // pattern, format, multipleOf, not, dependentRequired, dependentSchemas and the rest:
  // any change may refuse a value the old restriction accepted.
  out.push(`${path}: restriction changed from ${show(before)} to ${show(after)}`);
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
