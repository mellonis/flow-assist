import { expect, test } from 'bun:test';
import { interactiveRefusal, mouseEnabled, mouseOption, parseCli, runDaemonTui } from '../../main';
import { hostConfigSchema } from '../../config/schema';
import { validateConfigWriteValue } from '../../config/load';
import type { DetachOutcome } from '../../server/daemon';

test('the wheel is reported unless ui.mouse is explicitly false, and the key can be set', () => {
  expect(mouseEnabled({})).toBe(true);
  expect(mouseEnabled({ ui: {} })).toBe(true);
  expect(mouseEnabled({ ui: { mouse: true } })).toBe(true);
  // The way back to the terminal's own drag-to-select.
  expect(mouseEnabled({ ui: { mouse: false } })).toBe(false);
  expect(validateConfigWriteValue(hostConfigSchema, 'ui.mouse', false).ok).toBe(true);
  expect(validateConfigWriteValue(hostConfigSchema, 'ui.mouse', 'sometimes').ok).toBe(false);
});

test('the backend is asked for hover unless ui.hover or ui.mouse is false', () => {
  expect(mouseOption({})).toEqual({ hover: true });
  expect(mouseOption({ ui: { hover: true } })).toEqual({ hover: true });
  // A terminal that reports motion badly: the mouse without hover.
  expect(mouseOption({ ui: { hover: false } })).toBe(true);
  // No mouse, no hover, whatever ui.hover says.
  expect(mouseOption({ ui: { mouse: false } })).toBe(false);
  expect(mouseOption({ ui: { mouse: false, hover: true } })).toBe(false);
  expect(validateConfigWriteValue(hostConfigSchema, 'ui.hover', false).ok).toBe(true);
  expect(validateConfigWriteValue(hostConfigSchema, 'ui.hover', 'sometimes').ok).toBe(false);
});

test('parseCli maps argv to a subcommand', () => {
  expect(parseCli(['config', 'get', 'ai.model'])).toEqual({ cmd: 'config', args: ['get', 'ai.model'] });
  expect(parseCli(['plugins', 'ls'])).toEqual({ cmd: 'plugins', args: ['ls'] });
  expect(parseCli(['plugins', 'update', 'tracker'])).toEqual({ cmd: 'plugins', args: ['update', 'tracker'] });
  expect(parseCli([])).toEqual({ cmd: 'interactive', args: [] });
  expect(parseCli(['what is the status of ABC-123'])).toEqual({ cmd: 'prompt', args: ['what is the status of ABC-123'] });
});

// `--daemon` is accepted only as the sole argument: any other argv carrying it is a
// refusal, never a prompt whose text is a flag. The check sits before the one-shot path,
// which would otherwise swallow `--daemon` as the message.
test('--daemon with any other argument is a usage refusal before the one-shot path', () => {
  expect(parseCli(['--daemon'])).toEqual({ cmd: 'daemon', args: [] });
  // The flag is matched in any case, as `--help` and the subcommand words are: a capital
  // spelling must not become a prompt whose text is the flag.
  expect(parseCli(['--DAEMON'])).toEqual({ cmd: 'daemon', args: [] });
  for (const argv of [
    ['--daemon', 'hello'],
    ['hello', '--daemon'],
    ['--allow-writes', '--daemon'],
    ['--DAEMON', 'hello'],
    // A flag of someone else's subcommand is the same refusal, not that subcommand's args.
    ['config', '--daemon'],
  ]) {
    const parsed = parseCli(argv);
    expect(parsed.cmd).toBe('usage');
    expect(parsed.args).toEqual(argv);
  }
});

// The refusal is the real process's: the usage text on stderr, nothing on stdout, and the
// exit code 2 the brief promises — not only the classifier's `usage`. The child gets its
// own `XDG_CONFIG_HOME`, as every test that starts the CLI does: with `NODE_ENV` out of
// `test` the state dir is `configDir()`, so without one the start would read the person's
// settings and mint the guard's record beside them.
test('argv carrying --daemon exits 2 with the usage text on stderr', async () => {
  const { spawnSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const xdg = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-cli-daemon-usage-'));
  try {
    const cli = path.join(import.meta.dir, '..', '..', 'cli.ts');
    const env = { ...process.env, XDG_CONFIG_HOME: xdg, NODE_ENV: 'production' };
    const run = spawnSync('bun', [cli, '--daemon', 'hello'], { env, encoding: 'utf8' });
    expect(run.status).toBe(2);
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain('Usage:');
    expect(run.stderr).toContain('flow-assist --daemon');
    // The start's one write — the guard's record — lands in the temp dir the test pointed
    // the child at, so the pin leaves the person's own state untouched.
    expect(fs.existsSync(path.join(xdg, 'flow-assist', 'config.accepted.json'))).toBe(true);
  } finally {
    fs.rmSync(xdg, { recursive: true, force: true });
  }
});

// `--daemon` is the TUI on the shared brain: the daemon is raised (or found) FIRST, and
// only then does the interactive entry run. A raise that did not come up stops there —
// the honest line naming the log, exit 1 — and the TUI never starts on a local brain the
// person did not ask for. `runDaemonTui`'s two seams stand in for the daemon and the
// screen, so this needs neither a terminal nor a running process.
test('flow-assist --daemon alone raises the daemon then runs the TUI', async () => {
  const socket = '/state/flow-assist.sock';
  const before = process.exitCode;
  try {
    for (const kind of ['started', 'running'] as const) {
      const order: string[] = [];
      const out: string[] = [];
      const err: string[] = [];
      // A daemon raised here and one already up are the same happy path: the screen runs,
      // and the CLI says nothing before the screen takes over.
      const raised: DetachOutcome = kind === 'started'
        ? { kind: 'started', pid: 42, socket }
        : { kind: 'running', pid: 42, socket };
      await runDaemonTui(
        '/state',
        { out: (l: string) => out.push(l), err: (l: string) => err.push(l) },
        async () => { order.push('tui'); },
        async () => { order.push('raise'); return raised; },
      );
      // The raised daemon is awaited before the screen: the reverse order reads
      // ['tui', 'raise'].
      expect(order).toEqual(['raise', 'tui']);
      expect(out).toEqual([]);
      expect(err).toEqual([]);
      expect(process.exitCode).toBe(before);
    }

    // A raise that did not come up: the honest line names the log, the exit is 1, and the
    // interactive entry is never reached — no local brain the person did not ask for.
    const out: string[] = [];
    const err: string[] = [];
    let screens = 0;
    await runDaemonTui(
      '/state',
      { out: (l: string) => out.push(l), err: (l: string) => err.push(l) },
      async () => { screens++; },
      async () => ({ kind: 'failed', error: 'sk-daemon-raise-secret', log: '/state/flow-assist.serve.log' }),
    );
    expect(screens).toBe(0);
    expect(out).toEqual([]);
    // The outcome's own words are never printed: the log it names can carry a secret.
    expect(err).toEqual(['the daemon did not come up — see /state/flow-assist.serve.log']);
    expect(process.exitCode).toBe(1);
  } finally {
    // Bun keeps a 1 through `= undefined`: put back 0 when nothing was set before.
    process.exitCode = before ?? 0;
  }
});
test('the interactive screen is refused without a terminal, in a sentence — not a stack trace', () => {
  const yes = () => true;
  const no = () => false;
  // A terminal on both ends: go ahead.
  expect(interactiveRefusal({ isTTY: true }, { isTTY: true }, yes)).toBeNull();
  // stdout is a pipe / CI / TERM=dumb: flowtty's TtyBackend would throw.
  const piped = interactiveRefusal({ isTTY: false }, { isTTY: true }, no)!;
  expect(piped).toContain('needs a terminal');
  // The way that DOES work without one is named.
  expect(piped).toContain('flow-assist "your question"');
  // stdin redirected: keys cannot arrive, and without this the app would quit at once, silently.
  expect(interactiveRefusal({ isTTY: true }, { isTTY: false }, yes)).toContain('needs a terminal');
});

// `config get` names where the value comes from — on stderr, so `config get x | jq`
// still reads the bare value; `--session` belongs to a running app, and the CLI's own
// process ends with the command, so it is refused with the way that works.
test('config get says where the value comes from; config set --session is the app\'s', async () => {
  const { runConfig } = await import('../../main');
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
  const saved = process.exitCode;
  try {
    await runConfig(['get', 'ai.model'], { ai: { model: 'm1' } }, undefined, io);
    expect(out).toEqual(['"m1"']);
    expect(err).toEqual(['source: config']);
    out.length = 0; err.length = 0;
    await runConfig(['get', 'ai.baseUrl'], { ai: {} }, undefined, io);
    expect(out).toEqual(['no key ai.baseUrl']);
    expect(err).toEqual(['source: default']);
    out.length = 0; err.length = 0;
    // On stderr, like the source: stdout stays for a value.
    await runConfig(['set', '--session', 'ui.verbs', '["Thinking"]'], {}, undefined, io);
    expect(out).toEqual([]);
    expect(err.join('\n')).toMatch(/--session .*running app/);
    expect(err.join('\n')).toContain(':config set --session ui.verbs ["Thinking"]');
    expect(process.exitCode).toBe(1);
    err.length = 0;
    await runConfig(['unset', '--session', 'ui.verbs'], {}, undefined, io);
    expect(err.join('\n')).toContain(':config unset --session ui.verbs');
  } finally {
    // Bun keeps a 1 through `= undefined`: put back 0 when nothing was set before.
    process.exitCode = saved ?? 0;
  }
});

test('outside the app a settings file changed since it was last accepted is not used, and the CLI says why', async () => {
  const { spawnSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const xdg = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-cli-guard-'));
  const dir = path.join(xdg, 'flow-assist');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.local.json'), JSON.stringify({ ui: { verbs: ['Pondering'] } }));
  const cli = path.join(import.meta.dir, '..', '..', 'cli.ts');
  const env = { ...process.env, XDG_CONFIG_HOME: xdg, NODE_ENV: 'production' };
  const run = () => spawnSync('bun', [cli, 'config', 'get', 'ui.verbs'], { env, encoding: 'utf8' });
  expect(run().stdout).toContain('Pondering'); // the first start accepts the file
  fs.writeFileSync(path.join(dir, 'config.local.json'), JSON.stringify({ ui: { verbs: ['Scheming'] } }));
  const second = run();
  expect(second.stdout).toContain('Pondering');
  expect(second.stdout).not.toContain('Scheming');
  expect(second.stderr).toContain('flow-assist: config.local.json changed outside flow-assist since it was last accepted (ui.verbs) — not used; start flow-assist to review it');
});
