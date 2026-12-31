// A pipeline's typed arguments: the rules of the spec itself, the agreement between the
// pipeline's `args` and the agent file's `params`, and the binding of a caller's values to
// the texts `PipelineLaunchSpec.params` takes. Everything here is pure — no file is read.
//
// `required` absent means required: a pipeline argument is demanded unless it says
// otherwise. `pattern` and `enum` belong to a string argument. A non-string value renders
// to text with `String(value)`; a number also accepts a numeric string and a boolean the
// words true and false, since a schedule entry and a command line carry their values as
// text.
import type { AgentParam } from './agent-file.js';
import type { ArgSpec } from './pipeline-defs.js';

export type BindResult = { ok: true; values: Record<string, string> } | { ok: false; reason: 'invalid-args'; message: string };

// The text a value stands for when it fits the argument's type, or null when it does not.
function argText(type: ArgSpec['type'], value: unknown): string | null {
  if (typeof value === 'string') {
    if (type === 'string') return value;
    if (type === 'number') return value.trim() !== '' && Number.isFinite(Number(value)) ? value : null;
    return value === 'true' || value === 'false' ? value : null;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return type === 'number' || type === 'string' ? String(value) : null;
  }
  if (typeof value === 'boolean') return type === 'boolean' || type === 'string' ? String(value) : null;
  return null;
}

// Why a text breaks the argument's own pattern or enum, as a clause naming the value or
// null when it breaks neither. A pattern that does not compile breaks every value.
function textFault(spec: ArgSpec, text: string): string | null {
  if (spec.pattern !== undefined) {
    let re: RegExp;
    try {
      re = new RegExp(spec.pattern);
    } catch {
      return `its pattern «${spec.pattern}» does not compile`;
    }
    if (!re.test(text)) return `«${text}» does not match the pattern ${spec.pattern}`;
  }
  if (spec.enum !== undefined && !spec.enum.includes(text)) return `«${text}» is not one of ${spec.enum.join(', ')}`;
  return null;
}

// The text a default actually stands for, or null when it is no value at all: absent,
// off the argument's type, blank, or off its pattern or enum. A required file parameter
// is defaulted by the pipeline only when this is text.
function defaultText(spec: ArgSpec): string | null {
  if (spec.default === undefined) return null;
  const text = argText(spec.type, spec.default);
  if (text === null || text.trim() === '') return null;
  return textFault(spec, text) === null ? text : null;
}

// The spec's own rules: a pattern that compiles and belongs to a string, an enum that
// belongs to a string, a default of the argument's type that passes its pattern and enum.
// One sentence naming the key and the fault, or null when the spec is sound.
export function checkArgSpecs(args: Record<string, ArgSpec>): string | null {
  for (const [key, spec] of Object.entries(args)) {
    if (spec.enum !== undefined && spec.type !== 'string') return `args.${key}: an enum belongs to a string argument — the type is ${spec.type}`;
    if (spec.pattern !== undefined) {
      if (spec.type !== 'string') return `args.${key}: a pattern belongs to a string argument — the type is ${spec.type}`;
      try {
        new RegExp(spec.pattern);
      } catch {
        return `args.${key}: pattern «${spec.pattern}» does not compile`;
      }
    }
    if (spec.default !== undefined) {
      const text = argText(spec.type, spec.default);
      if (text === null) return `args.${key}: default «${String(spec.default)}» is not a ${spec.type}`;
      const fault = textFault(spec, text);
      if (fault) return `args.${key}: default ${fault}`;
      // A blank text is no value whatever the argument's `required` says: a required
      // file parameter would be refused by the launch's own check, an optional one would
      // fill its placeholder with nothing while being declared defaulted.
      if (text.trim() === '') return `args.${key}: a default cannot be empty`;
    }
  }
  return null;
}

// The one-set-of-names rule: every argument the pipeline declares is a parameter the
// agent file declares, and every parameter the file requires is declared by the pipeline
// as required or carries a default that is a real value — a blank or off-type default
// counts as none, so a run cannot pass `bindArgs` and then be refused by the launch's
// `needs parameters`. A pipeline may demand more than the file does, never less.
export function argsMatchParams(args: Record<string, ArgSpec>, params: readonly AgentParam[]): string | null {
  const takes = params.map((p) => p.name);
  for (const key of Object.keys(args)) {
    if (!takes.includes(key)) return `args.${key}: the agent file declares no parameter «${key}»${takes.length ? ` — it takes ${takes.join(', ')}` : ' — it takes none'}`;
  }
  for (const param of params) {
    if (param.optional) continue;
    const spec = args[param.name];
    if (!spec) return `args: the agent file requires the parameter «${param.name}», and the pipeline declares no argument of that name`;
    if (spec.required === false && defaultText(spec) === null) return `args.${param.name}: the agent file requires this parameter, so the pipeline may not leave it optional with no default`;
  }
  return null;
}

// The values a run is given, as the texts the launch takes: defaults fill what the caller
// left out, and an undeclared name, a missing required argument, a wrong type, a value off
// its pattern or enum refuses the whole binding. An optional argument with no value is
// absent from the result, so the file's `{{name}}` fills with nothing.
export function bindArgs(args: Record<string, ArgSpec>, given: Record<string, unknown>): BindResult {
  const takes = Object.keys(args);
  for (const name of Object.keys(given)) {
    if (Object.hasOwn(args, name)) continue;
    return { ok: false, reason: 'invalid-args', message: `the pipeline declares no argument «${name}»${takes.length ? ` — it takes ${takes.join(', ')}` : ' — it takes none'}` };
  }
  const values: Record<string, string> = {};
  for (const [name, spec] of Object.entries(args)) {
    const raw = given[name];
    const absent = raw === undefined || raw === null;
    const required = spec.required !== false;
    let text: string | null;
    if (absent) {
      if (spec.default === undefined) {
        if (required) return { ok: false, reason: 'invalid-args', message: `the argument «${name}» is required and no value was given` };
        continue;
      }
      text = argText(spec.type, spec.default);
      if (text === null) return { ok: false, reason: 'invalid-args', message: `the argument «${name}»: its default «${String(spec.default)}» is not a ${spec.type}` };
    } else {
      text = argText(spec.type, raw);
      if (text === null) return { ok: false, reason: 'invalid-args', message: `the argument «${name}» must be a ${spec.type} — «${String(raw)}» is not one` };
    }
    const fault = textFault(spec, text);
    if (fault) return { ok: false, reason: 'invalid-args', message: `the argument «${name}»: ${fault}` };
    if (required && text.trim() === '') return { ok: false, reason: 'invalid-args', message: `the argument «${name}» is required and the value is empty` };
    values[name] = text;
  }
  return { ok: true, values };
}
