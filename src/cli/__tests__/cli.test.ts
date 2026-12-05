import { expect, test } from 'bun:test';
import { interactiveRefusal, mouseEnabled, mouseOption, parseCli, runDaemonTui, runServeReload } from '../../main';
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

// `--daemon` is retired: in any spelling it is a usage refusal, never a prompt whose
// text is a flag. The refusal names what replaced it (`flow-assist` alone).
test('--daemon is retired: any argv carrying it is a usage refusal before the one-shot path', () => {
  for (const argv of [
    ['--daemon'],
    ['--DAEMON'],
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
test('argv carrying --daemon exits 2 with the usage text and the line naming its replacement', async () => {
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
    expect(run.stderr).toContain('--daemon is gone: flow-assist alone raises the daemon and attaches to it');
    // The help no longer promises a flag that does nothing.
    expect(run.stderr).not.toContain('flow-assist --daemon');
    // The start's one write — the guard's record — lands in the temp dir the test pointed
    // the child at, so the pin leaves the person's own state untouched.
    expect(fs.existsSync(path.join(xdg, 'flow-assist', 'config.accepted.json'))).toBe(true);
  } finally {
    fs.rmSync(xdg, { recursive: true, force: true });
  }
});

// `flow-assist` alone is the machine's one brain: the daemon is raised (or found) FIRST,
// then the TUI attaches to it as a client, and only then does the screen run. A raise
// that did not come up stops there — the honest line naming the log, exit 1 — and the
// screen never starts on a brain of its own. `runDaemonTui`'s three seams stand in for
// the daemon, the attach and the screen, so this needs no terminal and no process.
test('flow-assist alone raises the daemon, attaches, then runs the TUI on that client', async () => {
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
      const client = { closeConnection() { /* the seam */ } } as never;
      await runDaemonTui(
        '/state',
        { out: (l: string) => out.push(l), err: (l: string) => err.push(l) },
        async (got) => { order.push('tui'); expect(got).toBe(client); },
        async () => { order.push('raise'); return raised; },
        async (at) => { order.push('attach'); expect(at).toBe(socket); return { kind: 'up', client }; },
      );
      // The raised daemon is awaited before the attach, and the attach before the screen:
      // a local brain would put a 'brain' step before the attach.
      expect(order).toEqual(['raise', 'attach', 'tui']);
      expect(out).toEqual([]);
      expect(err).toEqual([]);
      expect(process.exitCode).toBe(before);
    }

    // A raise that did not come up: the honest line names the log, the exit is 1, and
    // neither the attach nor the screen is reached.
    const out: string[] = [];
    const err: string[] = [];
    let screens = 0;
    let attaches = 0;
    await runDaemonTui(
      '/state',
      { out: (l: string) => out.push(l), err: (l: string) => err.push(l) },
      async () => { screens++; },
      async () => ({ kind: 'failed', error: 'sk-daemon-raise-secret', log: '/state/flow-assist.serve.log' }),
      async () => { attaches++; return { kind: 'failed', error: 'never' }; },
    );
    expect(screens).toBe(0);
    expect(attaches).toBe(0);
    expect(out).toEqual([]);
    // The outcome's own words are never printed: the log it names can carry a secret.
    expect(err).toEqual(['the daemon did not come up — see /state/flow-assist.serve.log']);
    expect(process.exitCode).toBe(1);
  } finally {
    // Bun keeps a 1 through `= undefined`: put back 0 when nothing was set before.
    process.exitCode = before ?? 0;
  }
});

// Meeting a daemon of another wire — or one from before the flip, which refuses the
// flip's own greeting — prints the one command that ends it, VERBATIM, and exits 1. The
// daemon is never stopped or killed by this process: it may hold live turns and other
// clients. Nothing of the screen is built.
test('a pre-flip or other-wire daemon is met with flow-assist serve --stop, and nothing is killed', async () => {
  const before = process.exitCode;
  try {
    for (const reason of ['wire', 'verbs'] as const) {
      const out: string[] = [];
      const err: string[] = [];
      let screens = 0;
      await runDaemonTui(
        '/state',
        { out: (l: string) => out.push(l), err: (l: string) => err.push(l) },
        async () => { screens++; },
        async () => ({ kind: 'running', pid: 42, socket: '/state/flow-assist.sock' }),
        async () => ({ kind: 'refused', reason }),
      );
      expect(screens).toBe(0);
      expect(out).toEqual([]);
      expect(err).toEqual(['flow-assist serve --stop']);
      expect(process.exitCode).toBe(1);
    }
  } finally {
    process.exitCode = before ?? 0;
  }
});
test('serve --reload prints what applied and what waits for a restart, in the CLI\'s own words', async () => {
  const before = process.exitCode;
  try {
    const out: string[] = [];
    const err: string[] = [];
    await runServeReload(
      '/state',
      { out: (l: string) => out.push(l), err: (l: string) => err.push(l) },
      async () => ({ kind: 'done', outcome: { ok: true, applied: ['ai.model'], needsRestart: ['sessions.dir'] } }),
    );
    expect(out).toEqual([
      'applied ai.model',
      'needs a restart — flow-assist serve --stop, then flow-assist serve: sessions.dir',
    ]);
    expect(err).toEqual([]);
    expect(process.exitCode).toBe(before);

    // A daemon that answered with a refusal is a failure, in its own words.
    const refusedErr: string[] = [];
    await runServeReload(
      '/state',
      { out: () => {}, err: (l: string) => refusedErr.push(l) },
      async () => ({ kind: 'done', outcome: { refused: 'reload: no settings file is readable' } }),
    );
    expect(refusedErr).toEqual(['reload: no settings file is readable']);
    expect(process.exitCode).toBe(1);
  } finally {
    process.exitCode = before ?? 0;
  }
});
// The help leads with the two truths — the bare command and `serve` — and keeps config,
// plugins and the one-shot to one line each: no dump of a subcommand's flags.
test('the help leads with the two ways in, and the rest is one line each', async () => {
  const { spawnSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const xdg = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-cli-help-'));
  try {
    const cli = path.join(import.meta.dir, '..', '..', 'cli.ts');
    const env = { ...process.env, XDG_CONFIG_HOME: xdg, NODE_ENV: 'production' };
    const run = spawnSync('bun', [cli, '--help'], { env, encoding: 'utf8' });
    const out = `${run.stdout}${run.stderr}`;
    expect(out).toContain('Usage:');
    // The two truths lead: `flow-assist` alone, then `serve`.
    const tui = out.indexOf('flow-assist                       Start the TUI');
    const serve = out.indexOf('flow-assist serve');
    expect(tui).toBeGreaterThanOrEqual(0);
    expect(serve).toBeGreaterThan(tui);
    // `serve`'s grammar is its one entry — every verb in one bracket picture, the flags
    // named under it — never a flag as an entry of its own.
    expect(out).toContain('flow-assist serve [--stop|--restart|--reload|-d] [--force]');
    expect(out).toContain('--detach (-d)');
    expect(out).toContain('--reload');
    expect(out).not.toContain('flow-assist serve --stop');
    expect(out).not.toContain('flow-assist serve --detach');
    expect(out).not.toContain('flow-assist serve --reload');
    expect(out).not.toContain('flow-assist serve --restart');
    // The rest: one line each.
    expect(out).toContain('get|set|unset|help');
    expect(out).toContain('ls|install|trust|remove|update');
    expect(out).toContain('--allow-writes');
  } finally {
    fs.rmSync(xdg, { recursive: true, force: true });
  }
});

// The model's own shell cannot reload the person's settings: a reload approves `ai.*`,
// and the model never approves that for the person. The refusal is the real CLI process's,
// before any socket is opened.
test('serve --reload is refused from a model-run process, in its own words', async () => {
  const { spawnSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const xdg = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-cli-reload-model-'));
  try {
    const cli = path.join(import.meta.dir, '..', '..', 'cli.ts');
    const env = { ...process.env, XDG_CONFIG_HOME: xdg, NODE_ENV: 'production', FLOW_ASSIST_MODEL_SHELL: '1' };
    const run = spawnSync('bun', [cli, 'serve', '--reload'], { env, encoding: 'utf8' });
    expect(run.status).toBe(2);
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain('serve --reload: a model-run process cannot reload the person\'s settings');
    // The person's own command still speaks to a daemon (that it finds none is its line,
    // not a refusal for the origin): no daemon runs in this temp state dir.
    const person = spawnSync('bun', [cli, 'serve', '--reload'], { env: { ...env, FLOW_ASSIST_MODEL_SHELL: undefined }, encoding: 'utf8' });
    expect(person.stderr).not.toContain('model-run process');
  } finally {
    fs.rmSync(xdg, { recursive: true, force: true });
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
