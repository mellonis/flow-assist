import { expect, test } from 'bun:test';
import { completionCandidates } from '../completion';

// The top level completes the subcommand words and the flags that may precede a
// prompt. `--daemon` is retired and is never offered.
test('top level completes the subcommand words and the flags that precede a prompt', () => {
  const out = completionCandidates([], '');
  for (const word of ['config', 'plugins', 'schedule', 'pipeline', 'serve', 'completion', 'help', 'version', '--help', '-h', '--version', '-v', '--allow-writes']) {
    expect(out).toContain(word);
  }
  expect(out).not.toContain('--daemon');
});

test('top level filters by prefix', () => {
  expect(completionCandidates([], 'p')).toEqual(['pipeline', 'plugins']);
  expect(completionCandidates([], 'pl')).toEqual(['plugins']);
});

// A first word that is no subcommand is the one-shot prompt's text: nothing is ever
// offered over it.
test('a first word that is no subcommand is a prompt: no candidates', () => {
  expect(completionCandidates(['fix', 'my'], 'bu')).toEqual([]);
  expect(completionCandidates(['--allow-writes'], 'fix')).toEqual([]);
});

test('config completes its subcommand words', () => {
  expect(completionCandidates(['config'], '')).toEqual(['get', 'set', 'unset', 'migrate-theme', 'help']);
});

// Key completion is the in-app one (`completeConfigCommand`), so the shell and the
// `:` line cannot disagree: schema keys complete before they are ever set.
test('config get completes config keys from the data', () => {
  const out = completionCandidates(['config', 'get'], 'ui.m', { config: {} });
  expect(out).toContain('ui.mouse');
  for (const c of out) expect(c.startsWith('ui.m')).toBe(true);
});

test('config set with --session still completes keys', () => {
  const out = completionCandidates(['config', 'set', '--session'], 'ai.', { config: {} });
  expect(out).toContain('ai.providers');
  for (const c of out) expect(c.startsWith('ai.')).toBe(true);
});

test('plugins completes its verbs', () => {
  expect(new Set(completionCandidates(['plugins'], ''))).toEqual(new Set(['ls', 'list', 'install', 'trust', 'remove', 'update']));
});

test('plugins trust completes plugin names from the data', () => {
  expect(completionCandidates(['plugins', 'trust'], 'm', { pluginNames: ['mcp', 'gitlab'] })).toEqual(['mcp']);
});

test('plugins verbs offer --yes beside the names', () => {
  expect(completionCandidates(['plugins', 'trust'], '--', { pluginNames: ['mcp'] })).toEqual(['--yes']);
});

test('a spoken --yes is not offered again', () => {
  expect(completionCandidates(['plugins', 'trust', '--yes'], '', { pluginNames: ['mcp'] })).toEqual(['mcp']);
});

const SERVE_FLAGS = new Set(['--stop', '--restart', '--reload', '-d', '--detach', '--force']);
const SERVE_VERBS = new Set(['--stop', '--restart', '--reload', '-d', '--detach']);

test('serve completes its flags, and one verb spoken takes the others away', () => {
  expect(new Set(completionCandidates(['serve'], ''))).toEqual(SERVE_FLAGS);
  expect(completionCandidates(['serve', '--stop'], '')).toEqual(['--force']);
  expect(new Set(completionCandidates(['serve', '--force'], ''))).toEqual(SERVE_VERBS);
  expect(completionCandidates(['serve', '--stop', '--force'], '')).toEqual([]);
});

// `--force` names what a kill ends: beside `--reload` or `-d` the grammar refuses it
// (parseServeArgs), so those verbs leave nothing to say.
test('serve offers --force only beside the verbs that take it', () => {
  expect(completionCandidates(['serve', '--restart'], '')).toEqual(['--force']);
  expect(completionCandidates(['serve', '--reload'], '')).toEqual([]);
  expect(completionCandidates(['serve', '-d'], '')).toEqual([]);
  expect(completionCandidates(['serve', '--detach'], '')).toEqual([]);
});

test('schedule completes its verbs and then ids, add takes its flags', () => {
  expect(new Set(completionCandidates(['schedule'], ''))).toEqual(new Set(['add', 'remove', 'list', 'ls', 'history', 'pause', 'resume']));
  for (const sub of ['remove', 'history', 'pause', 'resume']) {
    expect(completionCandidates(['schedule', sub], '', { scheduleIds: ['s1', 's2'] })).toEqual(['s1', 's2']);
  }
  expect(completionCandidates(['schedule', 'history'], 's1', { scheduleIds: ['s1', 's2'] })).toEqual(['s1']);
  expect(completionCandidates(['schedule', 'pause'], 'm', { scheduleIds: ['morning-digest'] })).toEqual(['morning-digest']);
  expect(completionCandidates(['schedule', 'add'], '--')).toEqual(['--project', '--tz', '--arg', '--id', '--at', '--every', '--dry-run', '--no-catch-up']);
  expect(completionCandidates(['schedule', 'add'], '-p')).toEqual(['-p']);
});

test('pipeline run leaves the file to the shell', () => {
  expect(completionCandidates(['pipeline'], '')).toEqual(['run']);
  expect(completionCandidates(['pipeline', 'run'], '')).toEqual([]);
});

// `pipeline run <file>` takes `-p/--project` and `--param` beside the file
// (`runPipeline` refuses a zone or a seed), after it as much as before it.
test('pipeline run offers its flags beside the file', () => {
  expect(completionCandidates(['pipeline', 'run'], '--')).toEqual(['--project', '--param']);
  expect(new Set(completionCandidates(['pipeline', 'run', 'nightly.md'], ''))).toEqual(new Set(['-p', '--project', '--param']));
  expect(completionCandidates(['pipeline', 'run', 'nightly.md', '--project'], '')).toEqual(['-p', '--param']);
});

test('completion names the shells', () => {
  expect(completionCandidates(['completion'], '')).toEqual(['zsh', 'bash', 'fish']);
});

test('words after the CLI grammar blurs into prompt text: nothing offered', () => {
  expect(completionCandidates(['explain', 'this'], '')).toEqual([]);
});
