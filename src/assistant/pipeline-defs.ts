// Where pipeline definitions are, read at the moment of the call (no cache: the files
// are read at each start). Three places, the agent files' own (./agent-find.ts):
//
// - the project's: `<project>/.flow-assist/pipelines/*.yaml`, `<project>` being the git
//   top level of the shell's directory (else the directory itself). Read only inside
//   `shell.roots`, by real path: a directory or a file that is a link out of the roots
//   is refused, and with no roots set nothing is read at all.
// - the person's: `pipelines/*.yaml` in the directory the host keeps its settings in.
// - a plugin's: the files its `manifest.json` lists under `pipelines`, paths inside the
//   plugin's directory, named `<plugin>/<name>`.
//
// A pipeline's name is the file's basename without `.yaml`, held to the agent file's own
// name grammar; a name that fails it is refused when the file is read. A project's and a
// person's pipeline of one name: the project's is offered, the person's is kept as
// shadowed. A plugin's name carries its plugin, so it competes with neither. A file that
// cannot be used is listed as broken with its reason, and the other files are still read.
import fs from 'node:fs';
import path from 'node:path';
import { hostStateDir } from '../config/load.js';
import { readPluginManifest } from '../loader/compat.js';
import { gitRootOf } from './sessions.js';
import { realOf, shellRoots, within } from './shell.js';
import { AGENT_NAME } from './agent-file.js';
import { AGENT_FILE_CAP, isLinkOut, type PluginAgentSource } from './agent-find.js';
import { parseYaml } from './yaml-lite.js';
import { checkArgSpecs } from './pipeline-args.js';

export const PROJECT_PIPELINES_DIR = path.join('.flow-assist', 'pipelines');

export interface ArgSpec {
  type: 'string' | 'number' | 'boolean';
  required?: boolean;
  default?: string | number | boolean;
  pattern?: string;
  enum?: readonly string[];
  description?: string;
}
export interface PipelineOrigin {
  kind: 'project' | 'person' | 'plugin';
  path: string; // the definition file the entry was read from
  plugin?: string;
}
export interface PipelineDef {
  name: string;
  description?: string;
  agent: string;
  args: Record<string, ArgSpec>;
  allow: '*' | string[];
  disabled: boolean;
  seed?: string; // free text the launch passes as its draft — never an argument
  origin: PipelineOrigin;
}
// Exactly one of `def` and `broken` is set: a definition that cannot be used keeps its
// name and says why, so it is listed and never started. `agent` is the agent the document
// named, on a working entry and a broken one alike, so a broken definition still says
// which agent file it meant; absent when the document names none or is refused before its
// text is read.
export interface PipelineEntry {
  name: string;
  agent?: string;
  def?: PipelineDef;
  broken?: string;
}
export interface FoundPipelines {
  pipelines: PipelineEntry[]; // offered, sorted by name
  shadowed: Array<{ name: string; origin: PipelineOrigin }>; // a person's pipeline hidden by a project one of its name
  errors: Array<{ path: string; message: string }>;
}
export interface FindPipelinesInput {
  config: Record<string, unknown>;
  // The shell's directory, or null when no project is known: the person's and the
  // plugins' definitions are still read, the project's is not.
  cwd: string | null;
  plugins?: PluginAgentSource[];
  personDir?: string;
}

// The document's own keys. `name` is not one of them: a pipeline is named by its file.
const PIPELINE_KEYS = ['description', 'agent', 'args', 'allow', 'disabled', 'seed'] as const;
const ARG_SPEC_KEYS = ['type', 'required', 'default', 'pattern', 'enum', 'description'] as const;
const ARG_TYPES: readonly string[] = ['string', 'number', 'boolean'];

const isMapping = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const byName = (a: { name: string }, b: { name: string }): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
// The agent text a document names, whatever else the document gets wrong; a value that
// is not a non-empty string names none.
const agentTextOf = (doc: unknown): string | undefined => (isMapping(doc) && typeof doc.agent === 'string' && doc.agent.trim() ? doc.agent : undefined);

export function findPipelines({
  config,
  cwd,
  plugins = [],
  personDir = path.join(hostStateDir(), 'pipelines'),
}: FindPipelinesInput): FoundPipelines {
  const out: FoundPipelines = { pipelines: [], shadowed: [], errors: [] };
  const report = (file: string, message: string) => out.errors.push({ path: file, message });
  const taken = (name: string) => out.pipelines.some((p) => p.name === name);

  // One file: read through the checks and parsed into an entry. A file the source may not
  // read — outside the roots, outside the plugin — is an error and no entry: it is not a
  // pipeline of that source. A file that is there but cannot be used is an entry with its
  // reason, and an error beside it. A file that is not a regular file is not read at all,
  // and neither is one over `AGENT_FILE_CAP`: the directory is read at every call, so a
  // large file is refused by its size from the stat, never read into memory.
  const loadFile = (file: string, origin: PipelineOrigin, allow: (real: string) => string | null): PipelineEntry | null => {
    const real = realOf(file);
    const why = allow(real);
    if (why) { report(file, why); return null; }
    const base = path.basename(file);
    const bare = base.endsWith('.yaml') ? base.slice(0, -'.yaml'.length) : base;
    const name = origin.kind === 'plugin' ? `${origin.plugin}/${bare}` : bare;
    const bad = (reason: string): PipelineEntry => { report(file, reason); return { name, broken: reason }; };
    if (!base.endsWith('.yaml') || !AGENT_NAME.test(bare)) return bad(`the file name «${base}» is not a pipeline name — letters, digits and - before .yaml`);
    let text: string;
    try {
      const st = fs.statSync(real);
      if (!st.isFile()) return null; // a directory, a FIFO — never read
      if (st.size > AGENT_FILE_CAP) return bad(`the file is larger than ${AGENT_FILE_CAP / 1024} KiB`);
      text = fs.readFileSync(real, 'utf8');
    } catch (e) {
      return bad(`bad file: the file cannot be read: ${(e as Error).message}`);
    }
    const parsed = parseYaml(text);
    if (!parsed.ok) return bad(`bad file: ${parsed.error}`);
    const agent = agentTextOf(parsed.value);
    const read = readDef(parsed.value, name, origin);
    if (!read.ok) { report(file, read.reason); return { name, ...(agent !== undefined ? { agent } : {}), broken: read.reason }; }
    // The specs' own rules — a pattern that compiles, an enum and a default that fit the
    // type — are the argument checks' word; an argument that breaks them is broken here,
    // when the files are read, not at launch. The agreement with the agent file's `params`
    // needs the agent file, which this module does not resolve.
    const fault = checkArgSpecs(read.def.args);
    if (fault !== null) { report(file, fault); return { name, ...(agent !== undefined ? { agent } : {}), broken: fault }; }
    return { name, ...(agent !== undefined ? { agent } : {}), def: read.def };
  };
  const yamlFiles = (dir: string): string[] => {
    try { return fs.readdirSync(dir).filter((n) => n.endsWith('.yaml')).sort().map((n) => path.join(dir, n)); } catch { return []; }
  };

  // The project's — read only when the shell's directory is known.
  const roots = shellRoots(config).map(realOf);
  if (cwd !== null) {
    const realCwd = realOf(path.resolve(cwd));
    const base = gitRootOf(realCwd) ?? realCwd;
    const projectDir = path.join(base, PROJECT_PIPELINES_DIR);
    if (roots.length) {
      if (isLinkOut(projectDir, roots)) report(projectDir, 'the pipelines directory is a link out of shell.roots — not read');
      else if (roots.some((r) => within(realOf(projectDir), r))) {
        for (const file of yamlFiles(projectDir)) {
          const entry = loadFile(file, { kind: 'project', path: file }, (real) => (roots.some((r) => within(real, r)) ? null : 'the file is a link out of shell.roots — not read'));
          if (entry) out.pipelines.push(entry);
        }
      }
    }
  }

  // The person's: a name a project entry holds is shadowed, broken or not — the project's
  // file of that name is the one the pipeline is, and it works again once fixed.
  for (const file of yamlFiles(personDir)) {
    const origin: PipelineOrigin = { kind: 'person', path: file };
    const entry = loadFile(file, origin, () => null);
    if (!entry) continue;
    if (taken(entry.name)) out.shadowed.push({ name: entry.name, origin });
    else out.pipelines.push(entry);
  }

  // The plugins': each name carries its plugin, so a clash is a second path of the same
  // plugin naming one pipeline.
  for (const plugin of plugins) {
    const manifest = readPluginManifest(plugin.dir);
    const listed = manifest?.pipelines;
    if (listed === undefined) continue;
    const manifestFile = path.join(plugin.dir, 'manifest.json');
    if (!Array.isArray(listed) || !listed.every((p) => typeof p === 'string' && p)) {
      report(manifestFile, '"pipelines" is not a list of paths inside the plugin');
      continue;
    }
    const realDir = realOf(plugin.dir);
    for (const p of listed as string[]) {
      const file = path.resolve(plugin.dir, p);
      const entry = loadFile(file, { kind: 'plugin', path: file, plugin: plugin.name }, (real) => (within(real, realDir) && real !== realDir ? null : `"${p}" is outside the plugin's directory`));
      if (!entry) continue;
      if (taken(entry.name)) report(file, `another path of the plugin already names the pipeline «${entry.name}»`);
      else out.pipelines.push(entry);
    }
  }

  out.pipelines.sort(byName);
  out.shadowed.sort(byName);
  return out;
}

type DefRead = { ok: true; def: PipelineDef } | { ok: false; reason: string };

// The document: the pipeline's own keys, and no other. A key the shape does not name is
// refused by name — `name` above all, which belongs to the file.
function readDef(doc: unknown, name: string, origin: PipelineOrigin): DefRead {
  if (!isMapping(doc)) return { ok: false, reason: 'bad file: the document is not a mapping' };
  for (const key of Object.keys(doc)) {
    if (!(PIPELINE_KEYS as readonly string[]).includes(key)) return { ok: false, reason: `unknown key "${key}"` };
  }

  let description: string | undefined;
  if (doc.description !== undefined) {
    if (typeof doc.description !== 'string') return { ok: false, reason: 'description is not text' };
    description = doc.description;
  }

  const agent = doc.agent;
  if (typeof agent !== 'string' || !agent.trim()) return { ok: false, reason: 'agent not found: the document names no agent' };

  const args: Record<string, ArgSpec> = {};
  if (doc.args !== undefined) {
    if (!isMapping(doc.args)) return { ok: false, reason: '"args" is not a mapping of argument specs' };
    for (const [key, raw] of Object.entries(doc.args)) {
      if (!isMapping(raw)) return { ok: false, reason: `args.${key} is not an argument spec` };
      const spec = readArgSpec(key, raw);
      if (!spec.ok) return { ok: false, reason: spec.reason };
      args[key] = spec.spec;
    }
  }

  let allow: '*' | string[] = [];
  if (doc.allow !== undefined) {
    const value = doc.allow;
    if (value === '*') allow = '*';
    else if (Array.isArray(value) && value.every((p) => typeof p === 'string')) allow = value as string[];
    else return { ok: false, reason: 'allow is not "*" or a list of plugin names' };
  }

  let disabled = false;
  if (doc.disabled !== undefined) {
    if (typeof doc.disabled !== 'boolean') return { ok: false, reason: 'disabled is not true or false' };
    disabled = doc.disabled;
  }

  let seed: string | undefined;
  if (doc.seed !== undefined) {
    if (typeof doc.seed !== 'string') return { ok: false, reason: 'seed is not text' };
    seed = doc.seed;
  }

  return {
    ok: true,
    def: {
      name,
      ...(description !== undefined ? { description } : {}),
      agent,
      args,
      allow,
      disabled,
      ...(seed !== undefined ? { seed } : {}),
      origin,
    },
  };
}

type SpecRead = { ok: true; spec: ArgSpec } | { ok: false; reason: string };

// One argument's spec, read field by field: a field's own type is what makes the record
// an ArgSpec. What the values themselves must satisfy — a pattern that compiles, an enum
// that fits, a default the spec accepts — belongs to the argument checks (pipeline-args.ts).
function readArgSpec(key: string, raw: Record<string, unknown>): SpecRead {
  const bad = (what: string): SpecRead => ({ ok: false, reason: what });
  for (const k of Object.keys(raw)) {
    if (!(ARG_SPEC_KEYS as readonly string[]).includes(k)) return bad(`unknown key "args.${key}.${k}"`);
  }
  const type = raw.type;
  if (typeof type !== 'string' || !ARG_TYPES.includes(type)) return bad(`args.${key}.type is not string, number or boolean`);
  const spec: ArgSpec = { type: type as ArgSpec['type'] };
  if (raw.required !== undefined) {
    if (typeof raw.required !== 'boolean') return bad(`args.${key}.required is not true or false`);
    spec.required = raw.required;
  }
  if (raw.default !== undefined) {
    if (!['string', 'number', 'boolean'].includes(typeof raw.default)) return bad(`args.${key}.default is not a string, a number or a boolean`);
    spec.default = raw.default as string | number | boolean;
  }
  if (raw.pattern !== undefined) {
    if (typeof raw.pattern !== 'string') return bad(`args.${key}.pattern is not text`);
    spec.pattern = raw.pattern;
  }
  if (raw.enum !== undefined) {
    if (!Array.isArray(raw.enum) || !raw.enum.every((e) => typeof e === 'string')) return bad(`args.${key}.enum is not a list of strings`);
    spec.enum = raw.enum as string[];
  }
  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string') return bad(`args.${key}.description is not text`);
    spec.description = raw.description;
  }
  return { ok: true, spec };
}
