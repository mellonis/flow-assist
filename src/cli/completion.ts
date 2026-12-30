// The CLI's word completion for the shell (src/cli/completion-scripts.ts on the shell
// side): given the words already on the command line and the word being typed, the
// words that may come next. Pure and offline — every dynamic list (config keys,
// plugin names, schedule ids) arrives in `CompletionData`, so a Tab press reads no
// filesystem here and the grammar stays beside the argv it completes. The `config`
// family completes through `completeConfigCommand`, the same key completer the in-app
// `:` line runs, so the two cannot disagree.

import { completeConfigCommand } from '../config/commands.js';
import { hostConfigSchema } from '../config/schema.js';

export type CompletionData = {
  // The loaded config object: a set key completes whether or not it is set.
  config?: unknown;
  // Names for `plugins install|trust|remove|update`.
  pluginNames?: readonly string[];
  // Entry ids for `schedule remove|history|pause|resume`.
  scheduleIds?: readonly string[];
};

// The first words the CLI dispatches on (parseCli in src/main.ts), plus the flags
// that precede a prompt. `--daemon` is retired and is never offered.
const TOP_LEVEL = ['config', 'plugins', 'schedule', 'pipeline', 'serve', 'completion', 'help', 'version', '--help', '-h', '--version', '-v', '--allow-writes', '--socket'];

const SERVE_VERBS = ['--stop', '--restart', '--reload', '-d', '--detach'];

const PLUGINS_VERBS = ['ls', 'list', 'install', 'trust', 'remove', 'update'];

const SCHEDULE_SUBS = ['add', 'remove', 'list', 'ls', 'history', 'pause', 'resume'];
const SCHEDULE_ADD_FLAGS = ['-p', '--project', '--tz', '--arg', '--id', '--at', '--every', '--dry-run', '--no-catch-up'];

const SHELLS = ['zsh', 'bash', 'fish'];

const filter = (words: readonly string[], prefix: string): string[] => {
  const p = prefix.toLowerCase();
  return words.filter((w) => w.toLowerCase().startsWith(p));
};

// Words spoken already are not offered again (`serve --stop <TAB>` offers no second
// verb, `plugins trust --yes <TAB>` still offers names).
const without = (words: readonly string[], spoken: readonly string[]): string[] =>
  words.filter((w) => !spoken.includes(w));

// Completion for the `config` family: the words after `config` become the line text
// `completeConfigCommand` reads — the prefix spelled as the last word, an empty
// prefix as the trailing space the next word sits after.
function configCandidates(rest: readonly string[], prefix: string, data: CompletionData): string[] {
  const text = [...rest, prefix].join(' ');
  return completeConfigCommand(text, data.config, hostConfigSchema).candidates;
}

function pluginsCandidates(prior: readonly string[], prefix: string, data: CompletionData): string[] {
  const verb = (prior[1] ?? '').toLowerCase();
  if (!verb) return filter(PLUGINS_VERBS, prefix);
  if (!PLUGINS_VERBS.includes(verb)) return [];
  // The name and `--yes` follow in either order; `ls`/`list` take neither, and a
  // `--yes` already spoken is not offered again.
  if (verb === 'ls' || verb === 'list') return [];
  const spoken = prior.slice(2);
  const left = [...without(data.pluginNames ?? [], spoken), ...(spoken.includes('--yes') ? [] : ['--yes'])];
  return filter(left, prefix);
}

function serveCandidates(prior: readonly string[], prefix: string): string[] {
  const spoken = prior.slice(1);
  const verb = SERVE_VERBS.find((w) => spoken.includes(w));
  const hasForce = spoken.includes('--force');
  // One verb is the whole grammar (`parseServeArgs`), and `--force` names what a kill
  // ends: it belongs only beside `--stop`/`--restart` — beside `--reload` or `-d` it
  // is refused, so those verbs leave nothing more to say.
  const left = verb !== undefined
    ? (!hasForce && (verb === '--stop' || verb === '--restart') ? ['--force'] : [])
    : [...without(SERVE_VERBS, spoken), ...(hasForce ? [] : ['--force'])];
  return filter(left, prefix);
}

function scheduleCandidates(prior: readonly string[], prefix: string, data: CompletionData): string[] {
  const sub = (prior[1] ?? '').toLowerCase();
  if (!sub) return filter(SCHEDULE_SUBS, prefix);
  if (!SCHEDULE_SUBS.includes(sub)) return [];
  if (sub === 'remove' || sub === 'history' || sub === 'pause' || sub === 'resume') {
    return prior.length === 2 ? filter(data.scheduleIds ?? [], prefix) : [];
  }
  // `add <line> <pipeline>`: the positionals are for the shell's own completion to fill
  // in later; the flags may come after any of them.
  if (sub === 'add') return filter(without(SCHEDULE_ADD_FLAGS, prior.slice(2)), prefix);
  return [];
}

function pipelineCandidates(prior: readonly string[], prefix: string): string[] {
  if (prior.length === 1) return filter(['run'], prefix);
  if ((prior[1] ?? '').toLowerCase() !== 'run') return [];
  // The file is the shell's own file completion to fill; beside it — before or after
  // — `runPipeline` takes `-p`/`--project` and `--param` (it refuses a zone or a seed).
  const spoken = prior.slice(2);
  const atFile = prior.length === 2 && !prefix.startsWith('-');
  return atFile ? [] : filter(without(['-p', '--project', '--param'], spoken), prefix);
}

// The words after `flow-assist`, before the cursor (`prior`) and the word being typed
// (`prefix`, an empty string for a fresh word). An unknown first word is the one-shot
// prompt's text — over it nothing is ever offered.
export function completionCandidates(prior: readonly string[], prefix: string, data: CompletionData = {}): string[] {
  const head = (prior[0] ?? '').toLowerCase();
  if (!prior.length) return filter(TOP_LEVEL, prefix).sort((a, b) => a.localeCompare(b));
  switch (head) {
    case 'config':
      return configCandidates(prior.slice(1), prefix, data);
    case 'plugins':
      return pluginsCandidates(prior, prefix, data);
    case 'serve':
      return serveCandidates(prior, prefix);
    case 'schedule':
      return scheduleCandidates(prior, prefix, data);
    case 'pipeline':
      return pipelineCandidates(prior, prefix);
    case 'completion':
      return prior.length === 1 ? filter(SHELLS, prefix) : [];
    default:
      return [];
  }
}
