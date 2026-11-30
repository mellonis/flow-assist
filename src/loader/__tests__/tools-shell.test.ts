// run_command's own checks: where it may run, and what the model is told about the
// machine. The y/n and the background refusal are the chat's — shell.e2e.test.ts.
import { expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createShellState } from '../../assistant/shell.ts';
import { commandCwd, platformLine, probePrograms, runCommandDescription, shellTools } from '../tools-shell.ts';
import { settleUntil } from '../../__tests__/helpers/scripted';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-runcmd-')));

test('the cwd defaults to the first root; with no roots, to the process directory', () => {
  const root = tmp();
  expect(commandCwd({ fs: { roots: [root] } }, undefined)).toBe(root);
  expect(commandCwd({}, '')).toBe(process.cwd());
});

test('shell.roots is where run_command starts and what it stays inside; fs.roots only when it is unset', () => {
  const root = tmp();
  const other = tmp();
  const config = { shell: { roots: [root] }, fs: { roots: [other] } };
  expect(commandCwd(config, undefined)).toBe(root);
  expect(() => commandCwd(config, other)).toThrow(/outside the configured roots/);
  expect(commandCwd({ fs: { roots: [other] } }, undefined)).toBe(other);
  // With no roots at all, the refusal names the key to set.
  expect(() => commandCwd({}, '/tmp')).toThrow(/shell\.roots/);
  expect(runCommandDescription(config)).toContain(`It starts at ${root}`);
});

test('a cwd inside a root is taken, relative to the current directory or absolute', () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'pkg'));
  fs.mkdirSync(path.join(root, 'pkg', 'src'));
  expect(commandCwd({ fs: { roots: [root] } }, 'pkg')).toBe(path.join(root, 'pkg'));
  expect(commandCwd({ fs: { roots: [root] } }, path.join(root, 'pkg'))).toBe(path.join(root, 'pkg'));
  expect(commandCwd({ fs: { roots: [root] } }, 'src', path.join(root, 'pkg'))).toBe(path.join(root, 'pkg', 'src'));
  expect(commandCwd({ fs: { roots: [root] } }, '..', path.join(root, 'pkg'))).toBe(root);
});

test('the cwd argument is a cd — it stays; a cd inside the command stays too', async () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'a'));
  fs.mkdirSync(path.join(root, 'b'));
  const config = { fs: { roots: [root] } };
  const shell = createShellState(() => config);
  const g = shellTools(config);
  await g.exec('run_command', { command: 'true', cwd: 'a' }, { shell } as never);
  expect(shell.cwd()).toBe(path.join(root, 'a'));
  const out = await g.exec('run_command', { command: 'cd ../b' }, { shell } as never);
  expect(shell.cwd()).toBe(path.join(root, 'b'));
  expect(out).toContain(`Ran in ${path.join(root, 'a')}`);
  expect(out).toContain(`Directory now: ${path.join(root, 'b')}`);
  const refused = await g.exec('run_command', { command: 'cd /' }, { shell } as never);
  expect(refused).toContain('cd led outside the roots');
  expect(shell.cwd()).toBe(path.join(root, 'b'));
});

test('a cwd outside the roots is refused by THROWING', () => {
  const root = tmp();
  expect(() => commandCwd({ fs: { roots: [root] } }, '/etc')).toThrow(/outside the configured roots/);
  expect(() => commandCwd({ fs: { roots: [root] } }, '../..')).toThrow(/outside the configured roots/);
  expect(() => commandCwd({}, '/tmp')).toThrow(/no roots are configured/);
  expect(() => commandCwd({ fs: { roots: [root] } }, 'missing')).toThrow(/does not exist/);
});

test('a symlink in the clone that points out of it is refused', () => {
  const root = tmp();
  const outside = tmp();
  fs.symlinkSync(outside, path.join(root, 'escape'));
  expect(() => commandCwd({ fs: { roots: [root] } }, 'escape')).toThrow(/resolves through a link/);
});

test('a refusal throws from exec too — a write tool that returns is counted as done', async () => {
  const root = tmp();
  const g = shellTools({ fs: { roots: [root] } });
  await expect(g.exec('run_command', { command: 'echo hi', cwd: '/etc' }, {} as never)).rejects.toThrow(/outside/);
  await expect(g.exec('run_command', { command: '  ' }, {} as never)).rejects.toThrow(/command is required/);
  // A failing command is a RESULT: the model needs to see the failing test.
  const out = await g.exec('run_command', { command: 'echo boom; exit 2' }, {} as never);
  expect(out).toContain('(exit 2');
  expect(out).toContain('boom');
  expect(out).toContain(`Ran in ${root}`);
});

test('every call is a write — it pauses for the y/n', () => {
  expect(shellTools({}).tools[0]!.write).toBe(true);
});

test('the description tells the model the machine: platform, default cwd, what is installed', () => {
  const root = tmp();
  const d = runCommandDescription({ fs: { roots: [root] } }, ['git', 'bun']);
  expect(d).toContain(platformLine());
  expect(d).toContain(`It starts at ${root}`);
  expect(d).toContain('remembered between calls');
  expect(d).toMatch(/Installed: [^.]*\bgit\b/);
  expect(d).toContain('package.json scripts');
  expect(platformLine('darwin', 'arm64')).toContain("sed -i ''");
  expect(platformLine('linux', 'x64')).toBe('Linux x64');
});

test('the description says the true default — the app\'s start directory when it is inside a root — never just the first root', () => {
  const first = tmp();
  const second = tmp();
  fs.mkdirSync(path.join(second, 'sub'));
  const config = { shell: { roots: [first, second] } };
  // Started inside the SECOND root's own subdirectory — the old text always said the
  // first root regardless; the description now says where it actually starts.
  const d = runCommandDescription(config, [], path.join(second, 'sub'));
  expect(d).toContain(`It starts at ${path.join(second, 'sub')}`);
  expect(d).not.toContain(`It starts at ${first}`);
  expect(d).toContain(`shell.roots: ${first}, ${second}`);
});

test('the probe finds programs on PATH and does not throw on an empty PATH', () => {
  // Deterministic: the PATH is a directory of this test's own with a planted `git`, so
  // the answer cannot depend on the machine's own PATH or on when the probe's shell gets
  // scheduled under load. What must hold on the empty PATH is that it answers "none",
  // not an error.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-probe-'));
  try {
    fs.writeFileSync(path.join(dir, 'git'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    expect(probePrograms({ PATH: dir })).toContain('git');
    expect(probePrograms({ PATH: '' })).toEqual([]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('run_command opens its view and fills it as the command prints', async () => {
  const states: { text: string; exitCode?: number | null }[] = [];
  const ctx = {
    liveView: (kind: string, data: { text: string }) => {
      expect(kind).toBe('console');
      states.push(data);
      return { update: (d: { text: string; exitCode?: number | null }) => states.push(d), discard() {} };
    },
  };
  const gate = path.join(tmp(), 'gate');
  // The second print is behind a gate this test opens, not behind a sleep: two prints
  // separated in TIME give the reader's pipe one event `"ab"` whenever its scheduling
  // gap exceeds the separation, and no wait in the test can tell the two apart. The
  // gate makes `'a'` arrive alone by construction.
  const run = shellTools({}).exec('run_command', { command: `printf a; while [ ! -f '${gate}' ]; do sleep 0.02; done; printf b` }, ctx as never);
  try {
    await settleUntil(() => states.some((s) => s.text === 'a'));
  } catch (e) {
    // On failure say WHAT arrived: this test's subject is the pipe's chunk boundary, "the
    // state never said `a`" is only useful together with the chunks that came instead.
    throw new Error(`${(e as Error).message} — states: ${JSON.stringify(states)}`);
  } finally {
    // Unlatch whatever happened: a command left waiting for the gate keeps its `while`
    // loop alive past this test until its time limit kills it.
    fs.writeFileSync(gate, '');
  }
  const out = await run;
  expect(states[0]!.text).toBe('');
  expect(states.some((s) => s.text === 'a')).toBe(true);
  expect(states.at(-1)).toMatchObject({ text: 'ab', exitCode: 0 });
  expect(out).toContain('ab');
});

// The negative of the test above: what arrives faster than a window is not drawn on
// every chunk. Capping the whole output and pushing it through the chat costs the
// turn's own time, and a command printing for seconds would pay it thousands of times —
// the person sees the same block either way. The writes are paced, so each one is a
// chunk of its own: twenty of them over ~400 ms against a 200 ms window.
test('run_command draws its block once per window, not once per chunk', async () => {
  const seen: string[] = [];
  const ctx = {
    liveView: (_kind: string, _data: unknown) => ({
      update: (d: { text: string }) => { seen.push(d.text); },
      discard() {},
    }),
  };
  const cmd = 'i=0; while [ $i -lt 20 ]; do printf "line %s\\n" "$i"; sleep 0.02; i=$((i+1)); done';
  const out = await shellTools({}).exec('run_command', { command: cmd }, ctx as never) as string;
  expect(out).toContain('line 19');
  expect(seen.length).toBeGreaterThan(0);   // it is drawn while it runs…
  expect(seen.length).toBeLessThan(12);     // …but not once per write (twenty arrive)
  expect(seen.at(-1)).toContain('line 19'); // and the last one drawn is the finished block
});

// ─── cd: the model moves the shell's directory ───────────────────────────────
test('cd is a read-only tool of the shell group', () => {
  const def = shellTools({ shell: { roots: [tmp()] } }).tools.find((t) => t.function.name === 'cd');
  expect(def).toBeDefined();
  expect((def as { write?: unknown }).write).toBeUndefined();
  expect(def!.function.parameters).toMatchObject({ required: ['path'] });
});

test('cd moves the conversation\'s directory — relative to it or absolute — and names what it found', async () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'proj', 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'proj', 'AGENTS.md'), 'proj rules');
  const config = { shell: { roots: [root] } };
  const shell = createShellState(() => config);
  const g = shellTools(config);
  const out = await g.exec('cd', { path: 'proj' }, { shell } as never);
  expect(shell.cwd()).toBe(path.join(root, 'proj'));
  expect(shell.saved()).toBe(path.join(root, 'proj')); // what the session keeps
  expect(out).toContain(`now in ${path.join(root, 'proj')}`);
  expect(out).toContain(path.join(root, 'proj', 'AGENTS.md'));
  await g.exec('cd', { path: 'src' }, { shell } as never);
  expect(shell.cwd()).toBe(path.join(root, 'proj', 'src'));
  const back = await g.exec('cd', { path: root }, { shell } as never);
  expect(shell.cwd()).toBe(root);
  expect(back).toContain(`now in ${root}`);
  expect(back).toContain(`no AGENTS.md between here and ${root}`);
});

test('cd outside the roots is a tool error naming the roots, and the directory stays', async () => {
  const root = tmp();
  const other = tmp();
  fs.mkdirSync(path.join(root, 'a'));
  fs.symlinkSync(other, path.join(root, 'out'));
  const config = { shell: { roots: [root] } };
  const shell = createShellState(() => config);
  const g = shellTools(config);
  await g.exec('cd', { path: 'a' }, { shell } as never);
  await expect(g.exec('cd', { path: other }, { shell } as never)).rejects.toThrow(root);
  await expect(g.exec('cd', { path: '../..' }, { shell } as never)).rejects.toThrow(/outside the configured roots/);
  await expect(g.exec('cd', { path: '../out' }, { shell } as never)).rejects.toThrow(root); // a link out
  await expect(g.exec('cd', { path: 'missing' }, { shell } as never)).rejects.toThrow(/does not exist/);
  await expect(g.exec('cd', { path: ' ' }, { shell } as never)).rejects.toThrow(/path is required/);
  expect(shell.cwd()).toBe(path.join(root, 'a'));
});

test('cd with no roots configured is refused and names the key to set', async () => {
  const shell = createShellState(() => ({}));
  await expect(shellTools({}).exec('cd', { path: os.tmpdir() }, { shell } as never)).rejects.toThrow(/shell\.roots/);
});

test('the shell state says every time its directory is set', () => {
  const seen: (string | null)[] = [];
  const shell = createShellState(() => ({}), null, (d) => seen.push(d));
  shell.setCwd('/x');
  shell.setCwd(null);
  expect(seen).toEqual(['/x', null]);
});

test('a root that is a link: once the directory is stored real (pwd -P), cd .. and the real path are inside it', async () => {
  const real = tmp();
  fs.mkdirSync(path.join(real, 'a'));
  const holder = tmp();
  const link = path.join(holder, 'work');
  fs.symlinkSync(real, link);
  const other = tmp();
  fs.symlinkSync(other, path.join(real, 'out'));
  const config = { shell: { roots: [link] } };
  const shell = createShellState(() => config);
  shell.setCwd(path.join(real, 'a')); // what a command's `pwd -P` leaves
  const g = shellTools(config);
  await g.exec('cd', { path: '..' }, { shell } as never);
  expect(shell.cwd()).toBe(real);
  await g.exec('cd', { path: path.join(real, 'a') }, { shell } as never);
  expect(shell.cwd()).toBe(path.join(real, 'a'));
  await g.exec('cd', { path: path.join(link, 'a') }, { shell } as never); // spelled through the link
  expect(shell.cwd()).toBe(path.join(link, 'a'));
  // run_command's cwd follows the same rule.
  expect(commandCwd(config, '..', path.join(real, 'a'))).toBe(real);
  expect(commandCwd(config, real, path.join(real, 'a'))).toBe(real);
  // The real path is still the guard: a link out of the root is refused either way.
  await expect(g.exec('cd', { path: path.join(real, 'out') }, { shell } as never)).rejects.toThrow(/outside the configured roots/);
  expect(() => commandCwd(config, path.join(link, 'out'))).toThrow(/outside the configured roots/);
});

test('cd: ~ is the home directory; a file is not a directory; a missing path does not exist', async () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, 'file.txt'), 'x');
  const home = createShellState(() => ({ shell: { roots: [os.homedir()] } }));
  await shellTools({ shell: { roots: [os.homedir()] } }).exec('cd', { path: '~' }, { shell: home } as never);
  expect(home.cwd()).toBe(os.homedir());
  const config = { shell: { roots: [root] } };
  const shell = createShellState(() => config);
  const g = shellTools(config);
  await expect(g.exec('cd', { path: '~' }, { shell } as never)).rejects.toThrow(root); // outside: the roots named
  await expect(g.exec('cd', { path: 'file.txt' }, { shell } as never)).rejects.toThrow(/is not a directory/);
  await expect(g.exec('cd', { path: 'nowhere' }, { shell } as never)).rejects.toThrow(/does not exist/);
});

test('cd answers with the instructions its caller already read, when the ctx carries them', async () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'p'));
  const config = { shell: { roots: [root] } };
  const shell = createShellState(() => config);
  const read = { dir: path.join(root, 'p'), root, files: [{ path: '/already/read/AGENTS.md', text: 't', cut: 0 }] };
  const out = await shellTools(config).exec('cd', { path: 'p' }, { shell, projectInstructions: () => read } as never);
  expect(out).toContain('- /already/read/AGENTS.md');
});

test('run_command runs without the secret variables, names them once per conversation, and shell.passEnv lets one through', async () => {
  const { buildSecretSet, setActiveSecrets } = await import('../../assistant/secrets.ts');
  const { createShellState } = await import('../../assistant/shell.ts');
  const token = 'withheld-token-value-0001';
  const gh = 'passed-gh-token-value-0002';
  process.env.WIKI_TOKEN = token;
  process.env.GH_TOKEN = gh;
  setActiveSecrets(buildSecretSet({}, { WIKI_TOKEN: token, GH_TOKEN: gh }));
  try {
    const root = tmp();
    const config = { shell: { roots: [root], passEnv: ['GH_TOKEN'] } };
    const shell = createShellState(() => config);
    const g = shellTools(config);
    const first = await g.exec('run_command', { command: 'printf "wiki=%s gh=%s\\n" "${WIKI_TOKEN-unset}" "${GH_TOKEN-unset}"' }, { shell } as never) as string;
    expect(first).toContain('wiki=unset gh=‹secret GH_TOKEN›');
    expect(first).toContain('withheld from commands: WIKI_TOKEN — shell.passEnv lets a command see one');
    expect(first).not.toContain(token);
    const second = await g.exec('run_command', { command: 'true' }, { shell } as never) as string;
    expect(second).not.toContain('withheld from commands');
    // A conversation told anew (/clear, another session) is told again.
    shell.told.clear();
    const third = await g.exec('run_command', { command: 'true' }, { shell } as never) as string;
    expect(third).toContain('withheld from commands: WIKI_TOKEN');
  } finally {
    delete process.env.WIKI_TOKEN;
    delete process.env.GH_TOKEN;
    setActiveSecrets(null);
  }
});

// A background task's own `ShellState` (tools-core.ts's `subagent` case:
// `createShellState(() => bgConfig, parentCwd)`, starting where the parent
// conversation's shell was, not at the app's default) runs `run_command` no
// differently from the chat's own — the clean environment and the once-per-Set
// `told` note are keyed off `config`/`shell.told`, never off how or where the
// `ShellState` was created.
test('a background task\'s own ShellState — started at its parent\'s directory — still runs run_command without the secret variables', async () => {
  const { buildSecretSet, setActiveSecrets } = await import('../../assistant/secrets.ts');
  const { createShellState } = await import('../../assistant/shell.ts');
  const token = 'withheld-token-value-0003';
  process.env.WIKI_TOKEN = token;
  setActiveSecrets(buildSecretSet({}, { WIKI_TOKEN: token }));
  try {
    const root = tmp();
    const sub = path.join(root, 'sub');
    fs.mkdirSync(sub);
    const bgConfig = { shell: { roots: [root] } };
    // The parent's own shell is at `sub`; the background task's own state starts there
    // too, exactly as `tools-core.ts` builds it — never at `root`, the app's default.
    const bgShell = createShellState(() => bgConfig, sub);
    expect(bgShell.cwd()).toBe(sub);
    expect(bgShell.told.size).toBe(0); // its own, not the parent's
    const g = shellTools(bgConfig);
    const out = await g.exec('run_command', { command: 'printf "wiki=%s\\n" "${WIKI_TOKEN-unset}"' }, { shell: bgShell } as never) as string;
    expect(out).toContain('wiki=unset');
    expect(out).toContain('withheld from commands: WIKI_TOKEN');
    expect(out).not.toContain(token);
    expect(out).toContain(`Ran in ${sub}`);
  } finally {
    delete process.env.WIKI_TOKEN;
    setActiveSecrets(null);
  }
});

test('a config set the model runs through run_command writes the file but is not accepted — the next start asks; the person\'s own runner is not marked', async () => {
  const { spawnSync } = await import('node:child_process');
  const { runShell } = await import('../../assistant/shell.ts');
  const xdg = tmp();
  const dir = path.join(xdg, 'flow-assist');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.local.json'), '{}');
  const cli = path.join(import.meta.dir, '..', '..', 'cli.ts');
  const env = { ...process.env, XDG_CONFIG_HOME: xdg, NODE_ENV: 'production' };
  // The person's CLI first: it keeps the record.
  expect(spawnSync('bun', [cli, 'config', 'get', 'shell.autoRun'], { env, encoding: 'utf8' }).status).toBe(0);
  const root = tmp();
  const out = await shellTools({ shell: { roots: [root] } }).exec('run_command', { command: `XDG_CONFIG_HOME='${xdg}' NODE_ENV=production bun '${cli}' config set shell.autoRun true` }, { shell: createShellState(() => ({ shell: { roots: [root] } })) } as never) as string;
  expect(out).toContain('saved to config.local.json, but it waits for the person\'s yes in flow-assist');
  expect(JSON.parse(fs.readFileSync(path.join(dir, 'config.local.json'), 'utf8'))).toEqual({ shell: { autoRun: true } });
  const next = spawnSync('bun', [cli, 'config', 'get', 'shell.autoRun'], { env, encoding: 'utf8' });
  expect(next.stderr).toContain('config.local.json changed outside flow-assist since it was last accepted (shell.autoRun) — not used');
  expect(next.stdout).not.toContain('true');
  // `!command` runs through runShell with no environment of its own: not marked.
  const own = await runShell('printf "%s" "${FLOW_ASSIST_MODEL_SHELL-unset}"', { cwd: root });
  expect(own.output).toBe('unset');
});
