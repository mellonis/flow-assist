import { expect, test, afterEach } from 'bun:test';
import { parseCli, runComplete, runCompletionScript, localPluginNames } from '../../main';
import { completionCandidates } from '../completion';

const io = (): { out: string[]; err: string[]; io: { out: (l: string) => void; err: (l: string) => void } } => {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (l) => out.push(l), err: (l) => err.push(l) } };
};

const savedExit = process.exitCode;
// Bun keeps a previous exit code even when `undefined` is assigned back to it, so the
// restore targets 0 — the code before this file ever set one.
afterEach(() => { process.exitCode = savedExit ?? 0; });

test('parseCli classifies the two completion subcommands', () => {
  expect(parseCli(['completion', 'zsh'])).toEqual({ cmd: 'completion', args: ['zsh'] });
  expect(parseCli(['__complete', 'config', ''])).toEqual({ cmd: 'complete', args: ['config', ''] });
  // Anything else is still what it was: the one-shot prompt's text.
  expect(parseCli(['completionism', 'is', 'a', 'school'])).toEqual({ cmd: 'prompt', args: ['completionism', 'is', 'a', 'school'] });
});

// `__complete` answers for the shell's machinery and never errors: a prompt beside it
// may carry the retired `--daemon` word, and that must not turn a Tab press into a
// usage refusal on the terminal.
test('the completion seam is classified before the retired --daemon refusal', () => {
  expect(parseCli(['__complete', 'write', 'about', '--daemon', ''])).toEqual({ cmd: 'complete', args: ['write', 'about', '--daemon', ''] });
  expect(completionCandidates(['write', 'about', '--daemon'], '')).toEqual([]);
});

// What a Tab offers as a plugin name is what `plugins` will accept: a directory entry
// the loader's own name check refuses is never a candidate.
test('localPluginNames lists plugin names only', () => {
  const fs = require('node:fs') as typeof import('node:fs');
  const os = require('node:os') as typeof import('node:os');
  const path = require('node:path') as typeof import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-names-'));
  try {
    fs.mkdirSync(path.join(dir, 'good-name'));
    fs.mkdirSync(path.join(dir, 'bad name!'));
    fs.mkdirSync(path.join(dir, '.hidden'));
    expect(localPluginNames([dir])).toEqual(['good-name']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runCompletionScript prints a script per shell and refuses an unknown one', () => {
  for (const shell of ['zsh', 'bash', 'fish']) {
    const h = io();
    runCompletionScript([shell], h.io);
    expect(h.out.join('\n')).toContain('__complete');
    expect(h.err).toEqual([]);
    expect(process.exitCode).toBe(savedExit ?? 0);
  }
  const h = io();
  runCompletionScript(['nu'], h.io);
  expect(h.out).toEqual([]);
  expect(h.err.join('\n')).toContain('completion zsh|bash|fish');
  expect(process.exitCode).toBe(2);
});

test('runComplete prints one candidate per line and never fails', async () => {
  const deps = { pluginNames: () => ['mcp'], scheduleIds: () => [] as string[], config: {} };
  const h = io();
  await runComplete(['plugins', 'trust', ''], h.io, deps);
  // The engine also offers `--yes` beside the names (Task 1's contract).
  expect(h.out).toEqual(['mcp', '--yes']);
  expect(h.err).toEqual([]);
  expect(process.exitCode).toBe(savedExit ?? 0);
  // No word on the line at all: nothing is being completed.
  const empty = io();
  await runComplete([], empty.io, deps);
  expect(empty.out).toEqual([]);
});

// A Tab reads only what its family offers: a `config` line never lists the plugin
// directories or the schedule registry, and the config is read only for `config`.
test('runComplete gathers only what the family can use', async () => {
  let namesAsked = 0;
  let idsAsked = 0;
  const deps = {
    config: {},
    pluginNames: () => { namesAsked += 1; return ['mcp'] as string[]; },
    scheduleIds: () => { idsAsked += 1; return ['s1'] as string[]; },
  };
  const h1 = io();
  await runComplete(['config', 'get', ''], h1.io, deps);
  expect(namesAsked).toBe(0);
  expect(idsAsked).toBe(0);
  const h2 = io();
  await runComplete(['schedule', 'remove', ''], h2.io, deps);
  expect(idsAsked).toBe(1);
  expect(namesAsked).toBe(0);
  const h3 = io();
  await runComplete(['plugins', 'trust', ''], h3.io, deps);
  expect(namesAsked).toBe(1);
  expect(idsAsked).toBe(1);
});

// The real process's: a completion invocation exits 0 whatever it answers — a Tab
// must never break the shell. The child gets its own `XDG_CONFIG_HOME`, as every
// test that starts the CLI does.
test('the spawned CLI answers __complete with exit 0', async () => {
  const { spawnSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const xdg = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-cli-complete-'));
  try {
    const cli = path.join(import.meta.dir, '..', '..', 'cli.ts');
    const env = { ...process.env, XDG_CONFIG_HOME: xdg, NODE_ENV: 'production' };
    const run = spawnSync('bun', [cli, '__complete', 'plugins', 'trust', ''], { env, encoding: 'utf8' });
    expect(run.status).toBe(0);
  } finally {
    fs.rmSync(xdg, { recursive: true, force: true });
  }
});

// The help names the one line that installs it; a person reads `--help` first.
test('the usage text shows how to install the completion script', async () => {
  const { spawnSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const xdg = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-cli-help-'));
  try {
    const cli = path.join(import.meta.dir, '..', '..', 'cli.ts');
    const env = { ...process.env, XDG_CONFIG_HOME: xdg, NODE_ENV: 'production' };
    const run = spawnSync('bun', [cli, '--help'], { env, encoding: 'utf8' });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('completion <zsh|bash|fish>');
    expect(run.stdout).toContain('eval "$(flow-assist completion zsh)"');
  } finally {
    fs.rmSync(xdg, { recursive: true, force: true });
  }
});
