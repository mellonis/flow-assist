import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { completionScript } from '../completion-scripts';

// Each shell script is the thin seam between the shell's Tab and
// `flow-assist __complete <prior words…> <prefix>`: it hands over the words before
// the cursor and the word being typed as SEPARATE arguments, the prefix quoted so an
// empty one reaches the CLI as an empty word (that is every `X <TAB>` case). The
// CLI answers candidate words, one per line; the shell inserts them literally.

test('the zsh script completes through __complete', () => {
  const script = completionScript('zsh')!;
  expect(script).toContain('#compdef flow-assist');
  expect(script).toContain('__complete');
  expect(script).toContain('words[2,$((CURRENT-1))]');
  expect(script).toContain('${words[CURRENT]}');
  expect(script).toContain('compadd');
});

test('the bash script completes through __complete', () => {
  const script = completionScript('bash')!;
  expect(script).toContain('__complete');
  expect(script).toContain('COMP_WORDS[@]:1:$((COMP_CWORD-1))');
  expect(script).toContain('"${COMP_WORDS[COMP_CWORD]}"');
  // With nothing to offer the shell's own file completion answers (`pipeline run <file>`).
  expect(script).toContain('-o bashdefault -o default');
});

// fish's `commandline -xpc` already excludes the token being completed — only
// `commandline -ct` holds it — so the tokens minus the command name are the prior
// words and `-ct` is the prefix, with no token dropped after the fact. `complete`
  // carries no `-f`: an empty answer leaves the shell's file completion in place.
test('the fish script completes through __complete', () => {
  const script = completionScript('fish')!;
  expect(script).toContain('complete -c flow-assist');
  expect(script).not.toContain('complete -c flow-assist -f');
  expect(script).toContain('__complete');
  expect(script).toContain('commandline -xpc');
  expect(script).toContain('commandline -ct');
  expect(script).not.toContain('set -e tokens[-1]');
});

test('an unknown shell has no script', () => {
  expect(completionScript('nu')).toBeNull();
});

// The real shells, the real scripts, a `flow-assist` stub standing in for the CLI.
// What must hold at the seam: a candidate word reaches the shell LITERAL — a space
// in it stays one candidate, `~`, `*` and `$(…)` are never expanded or run — and no
// candidates means the shell's own file completion, never an inserted empty match.
// The CLI is invoked as `command flow-assist` so a person's own wrapper function or
// alias (common: one that resets the terminal afterwards) is never run inside the
// completion — its output would be read as candidates.

const glueSetup = (): { dir: string; script: string } => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-glue-'));
  const script = path.join(dir, 's');
  return { dir, script };
};

test('the bash glue inserts candidates literally and falls back to files', () => {
  const { dir, script } = glueSetup();
  try {
    // The stub records its argv on the side (a line of it would be read as a
    // candidate) and prints one hostile candidate per line.
    fs.writeFileSync(path.join(dir, 'flow-assist'), [
      '#!/bin/sh',
      'printf \'%s\' "$*" > "$FA_DIR/argv"',
      "printf '%s\\n' 'a b' '$(echo EXPANDED)' '~' '*'",
    ].join('\n'), { mode: 0o755 });
    fs.writeFileSync(script, completionScript('bash')!);
    const run = spawnSync('bash', ['-c', [
      'export PATH="$FA_DIR:$PATH"',
      "flow-assist() { echo WRAPPED; }",
      'source "$FA_DIR/s"',
      "COMP_WORDS=(flow-assist plugins '')",
      'COMP_CWORD=2',
      '_flow_assist_complete',
      'printf "R<%s>\\n" "${COMPREPLY[@]}"',
      'complete -p flow-assist',
    ].join('\n')], { env: { ...process.env, FA_DIR: dir }, encoding: 'utf8' });
    expect(run.stderr).toBe('');
    expect(run.stdout).not.toContain('WRAPPED');
    // Prior words and the prefix reach the CLI as separate arguments (the empty
    // prefix is the trailing space).
    expect(fs.readFileSync(path.join(dir, 'argv'), 'utf8')).toBe('__complete plugins ');
    // One row per candidate, kept literal: a space survives, and the harness
    // monkey of `$(echo EXPANDED)`, `~` and `*` is text, never executed or expanded.
    expect(run.stdout).toContain('R<a b>');
    expect(run.stdout).toContain('R<$(echo EXPANDED)>');
    expect(run.stdout).toContain('R<~>');
    expect(run.stdout).toContain('R<*>');
    expect(run.stdout).not.toContain('R<EXPANDED>');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the zsh glue keeps prior words whole and compadds only real candidates', () => {
  const { dir, script } = glueSetup();
  try {
    fs.writeFileSync(path.join(dir, 'flow-assist'), [
      '#!/bin/sh',
      'printf \'%s\' "$*" > "$FA_DIR/argv"',
      'if [ "$FA_EMPTY" = 1 ]; then exit 0; fi',
      "printf '%s\\n' 'mcp'",
    ].join('\n'), { mode: 0o755 });
    fs.writeFileSync(script, completionScript('zsh')!);
    const body = [
      'export PATH="$FA_DIR:$PATH"',
      // A wrapper function in the person's shell must never run: its output would
      // become candidates.
      'flow-assist() { print -r -- "WRAPPED"; }',
      'compadd() { print -r -- "COMPADD:$@"; }',
      '_files() { print -r -- "FILES"; }',
      'source "$FA_DIR/s"',
      'words=(flow-assist plugins trust ""); CURRENT=4',
      '_flow_assist',
    ].join('\n');
    const run = spawnSync('zsh', ['-c', body], { env: { ...process.env, FA_DIR: dir }, encoding: 'utf8' });
    expect(run.stderr).toBe('');
    expect(run.stdout).not.toContain('WRAPPED');
    // Prior words (`plugins trust`) and the empty prefix reach the CLI as separate argv.
    expect(fs.readFileSync(path.join(dir, 'argv'), 'utf8')).toBe('__complete plugins trust ');
    // compadd gets the candidate after `--`, and never an empty one.
    expect(run.stdout).toContain('COMPADD:-- mcp');
    expect(run.stdout).not.toContain('COMPADD:--\n');
    // When the CLI answers nothing, the shell's file completion takes over.
    const empty = spawnSync('zsh', ['-c', body], { env: { ...process.env, FA_DIR: dir, FA_EMPTY: '1' }, encoding: 'utf8' });
    expect(empty.stdout).toContain('FILES');
    expect(empty.stdout).not.toContain('COMPADD');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
