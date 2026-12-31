import { afterEach, expect, test } from 'bun:test';
import { interactiveRefusal, mouseEnabled, mouseOption, parseCli, resolveInteractiveSocket, runDaemonTui, runDaemonTuiAttached, runPipeline, runSchedule, runServeReload } from '../../main';
import { hostConfigSchema } from '../../config/schema';
import { acceptedConfigPath, validateConfigWriteValue, hostStateDir } from '../../config/load';
import { agentTrustPath } from '../../assistant/agent-trust.ts';
import { appendRun, pipelinesDir } from '../../assistant/runs-ledger';
import { readScheduleFiles, scheduleStatePath, schedulesFilePath, writePersonEntries, writeScheduleState } from '../../assistant/schedule-file.ts';
import { pipelineClock } from '../../assistant/pipeline-runs.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DetachOutcome } from '../../server/daemon';
import type { PipelineLaunchSpec } from '../../server/protocol';

// The person's files a test writes under the host settings directory. Under `bun test`
// that directory is one temp directory for the whole process, so an agent file, a pipeline
// definition or a run row left behind is one every other test file in the process reads:
// each written file is removed when its test ends.
const written: string[] = [];
afterEach(() => {
  for (const file of written.splice(0)) fs.rmSync(file, { force: true });
  // The files the schedule verbs write into the shared state directory leave with the
  // test too: the next test file in the process reads the same directory.
  clearScheduleState();
  fs.rmSync(agentTrustPath(), { force: true });
  fs.rmSync(acceptedConfigPath(), { force: true });
  fs.rmSync(path.join(pipelinesDir(), 'runs'), { recursive: true, force: true });
});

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
  expect(parseCli(['schedule', 'list'])).toEqual({ cmd: 'schedule', args: ['list'] });
  expect(parseCli(['pipeline', 'run', 'nightly'])).toEqual({ cmd: 'pipeline', args: ['run', 'nightly'] });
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
    // The schedule line names every flag it takes.
    for (const flag of ['--at', '--every', '--arg', '--id', '--project', '--tz', '--dry-run', '--no-catch-up']) {
      expect(out).toContain(flag);
    }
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
  try {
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
  } finally {
    fs.rmSync(xdg, { recursive: true, force: true });
  }
});

// `schedule add|list|remove|history` are the person's rows: the entries are a file in the
// host state the daemon reads, `add` records trust in its agent file, and `history` prints
// the runs ledger newest first, each line naming its verdict.
test('schedule add|list|remove|history are the person\'s rows', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-cli-schedule-'));
  const saved = process.exitCode;
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
  const agents = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(agents, { recursive: true });
  const agent = path.join(agents, 'cli-nightly.md');
  fs.writeFileSync(agent, '---\ndescription: nightly\nauto: reads\nwrites: ask\n---\nTidy the workspace.\n');
  // The pipeline the entry names: the person's own definition over the agent file.
  const definitions = path.join(hostStateDir(), 'pipelines');
  fs.mkdirSync(definitions, { recursive: true });
  const definition = path.join(definitions, 'cli-nightly.yaml');
  fs.writeFileSync(definition, 'description: nightly\nagent: cli-nightly\n');
  // Both files leave the shared state directory when the test ends.
  written.push(agent, definition);
  const config = { shell: { roots: [root] } };
  try {
    await runSchedule(['add', '0 4 * * *', 'cli-nightly', '-p', root, '--tz', 'UTC'], config, io);
    expect(err).toEqual([]);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain('added');
    const id = /^schedule (\S+) added/.exec(out[0]!)?.[1] ?? '';
    expect(id).not.toBe('');

    out.length = 0;
    await runSchedule(['list'], config, io);
    expect(out.join('\n')).toContain(id);
    expect(out.join('\n')).toContain('0 4 * * *');
    expect(out.join('\n')).toContain('cli-nightly');

    // The ledger the daemon appends to: two launches, newest first, each with its verdict.
    appendRun({ sourceKey: `schedule:${id}`, dedupeKey: `schedule:${id}@2026-12-04T04:00:00.000Z`, startedAt: '2026-12-03T04:00:01.000Z', endedAt: '2026-12-03T04:02:00.000Z', verdict: 'stopped', deferrals: [] }, 200);
    appendRun({ sourceKey: `schedule:${id}`, dedupeKey: `schedule:${id}@2026-12-04T04:00:00.000Z`, startedAt: '2026-12-04T04:00:01.000Z', endedAt: '2026-12-04T04:02:00.000Z', verdict: 'outcome', outcomeStatus: 'done', summary: 'tidied', caughtUp: true, deferrals: [] }, 200);
    out.length = 0;
    await runSchedule(['history', id], config, io);
    expect(out).toHaveLength(2);
    expect(out[0]).toContain('outcome');
    expect(out[0]).toContain('done');
    expect(out[0]).toContain('caught up');
    expect(out[1]).toContain('stopped');

    out.length = 0;
    await runSchedule(['remove', id], config, io);
    expect(out[0]).toContain('removed');
    out.length = 0;
    await runSchedule(['list'], config, io);
    expect(out.join('\n')).not.toContain(id);
    expect(process.exitCode).toBe(saved ?? 0);
  } finally {
    process.exitCode = saved ?? 0;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// A `schedule add` that succeeded but whose read-back cannot see the entry file says so by
// name: `next at never` would claim a line that never fires, and the line fired.
test('a schedule add whose next-at read fails says so, never "never"', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-cli-readback-'));
  const saved = process.exitCode;
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
  const agents = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(agents, { recursive: true });
  const agent = path.join(agents, 'cli-readback.md');
  fs.writeFileSync(agent, '---\ndescription: readback\nauto: reads\nwrites: ask\n---\nTidy.\n');
  const definitions = path.join(hostStateDir(), 'pipelines');
  fs.mkdirSync(definitions, { recursive: true });
  const definition = path.join(definitions, 'cli-readback.yaml');
  fs.writeFileSync(definition, 'description: readback\nagent: cli-readback\n');
  // Both files leave the shared state directory when the test ends.
  written.push(agent, definition);
  try {
    await runSchedule(['add', '0 4 * * *', 'cli-readback', '-p', root, '--tz', 'UTC'], { shell: { roots: [root] } }, io, {
      list: () => { throw new Error('the schedule file /state/schedules.yaml cannot be read'); },
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toContain('added');
    expect(out[0]).not.toContain('never');
    expect(out[0]).toContain('cannot be read');
  } finally {
    process.exitCode = saved ?? 0;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// A temp project for a schedule's root, the two pipelines the CLI's commands name, and
// the person's own schedule/state files wiped clean: every schedule test starts from none.
// The agent and pipeline files it writes go into `written`, so `afterEach` takes them out
// of the shared state directory.
function writeScheduleFixtures(names: readonly string[]): void {
  const agents = path.join(hostStateDir(), 'agents');
  const definitions = path.join(hostStateDir(), 'pipelines');
  fs.mkdirSync(agents, { recursive: true });
  fs.mkdirSync(definitions, { recursive: true });
  if (names.includes('release-notes')) {
    const agent = path.join(agents, 'release-notes.md');
    const definition = path.join(definitions, 'release-notes.yaml');
    fs.writeFileSync(agent, '---\ndescription: release notes\nauto: reads\nwrites: ask\nparams: version?\n---\nWrite the notes for version {{version}}.\n');
    fs.writeFileSync(definition, 'description: release notes\nagent: release-notes\nargs:\n  version:\n    type: string\n    required: false\n');
    written.push(agent, definition);
  }
  if (names.includes('nightly-check')) {
    const agent = path.join(agents, 'nightly-check.md');
    const definition = path.join(definitions, 'nightly-check.yaml');
    fs.writeFileSync(agent, '---\ndescription: nightly check\nauto: reads\nwrites: ask\n---\nCheck the workspace.\n');
    fs.writeFileSync(definition, 'description: nightly check\nagent: nightly-check\n');
    written.push(agent, definition);
  }
}

// The person's schedule lever in the settings file: every CLI test shares that one temp
// file, so only the `schedules` key is cleared and nothing else in it is touched.
function clearScheduleLever(): void {
  const file = path.join(hostStateDir(), 'config.local.json');
  if (!fs.existsSync(file)) return;
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  if (!('schedules' in saved)) return;
  delete saved.schedules;
  if (Object.keys(saved).length) fs.writeFileSync(file, JSON.stringify(saved));
  else fs.rmSync(file, { force: true });
}

function clearScheduleState(): void {
  fs.rmSync(schedulesFilePath(), { force: true });
  fs.rmSync(scheduleStatePath(), { force: true });
  clearScheduleLever();
}

// `schedule add` speaks the entry shape: the cron line and pipeline are positional, the
// other two kinds take `--at` / `--every`, `--arg` fills the pipeline's arguments, and
// the entry carries `catchUp: once` unless `--no-catch-up` says otherwise.
test('schedule add writes the three kinds with their args and prints the added line', async () => {
  clearScheduleState();
  writeScheduleFixtures(['release-notes', 'nightly-check']);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-cli-kinds-'));
  const config = { shell: { roots: [root] } };
  const saved = process.exitCode;
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
  const prevNow = pipelineClock.now;
  pipelineClock.now = () => Date.parse('2026-05-01T00:00:00.000Z');
  try {
    await runSchedule(['add', '0 9 * * *', 'release-notes', '--arg', 'version=1.2.3'], config, io);
    expect(err).toEqual([]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^schedule \S+ added/);
    const cronId = /^schedule (\S+) added/.exec(out[0]!)?.[1] ?? '';
    expect(cronId).not.toBe('');
    const cronEntry = readScheduleFiles().entries.find((e) => e.id === cronId);
    expect(cronEntry).toMatchObject({
      pipeline: 'release-notes', cron: '0 9 * * *', args: { version: '1.2.3' }, catchUp: 'once', enabled: true,
    });
    expect(cronEntry?.at).toBeUndefined();
    expect(cronEntry?.every).toBeUndefined();
    expect(typeof cronEntry?.timezone).toBe('string');

    out.length = 0;
    await runSchedule(['add', '--at', '2026-06-01T09:00:00+03:00', 'release-notes'], config, io);
    expect(err).toEqual([]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^schedule \S+ added/);
    const atId = /^schedule (\S+) added/.exec(out[0]!)?.[1] ?? '';
    expect(atId).not.toBe('');
    const atEntry = readScheduleFiles().entries.find((e) => e.id === atId);
    expect(atEntry).toMatchObject({ pipeline: 'release-notes', at: '2026-06-01T09:00:00+03:00', catchUp: 'once' });
    expect(atEntry?.cron).toBeUndefined();
    expect(atEntry?.every).toBeUndefined();

    out.length = 0;
    await runSchedule(['add', '--every', '1h', 'nightly-check'], config, io);
    expect(err).toEqual([]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^schedule \S+ added/);
    const everyId = /^schedule (\S+) added/.exec(out[0]!)?.[1] ?? '';
    expect(everyId).not.toBe('');
    const everyEntry = readScheduleFiles().entries.find((e) => e.id === everyId);
    expect(everyEntry).toMatchObject({ pipeline: 'nightly-check', every: '1h', catchUp: 'once' });
    expect(everyEntry?.cron).toBeUndefined();
    expect(everyEntry?.at).toBeUndefined();

    // `--id`, `--dry-run` and `--no-catch-up` shape the entry; `--tz` rides it through.
    out.length = 0;
    await runSchedule(['add', '--every', '30m', '--id', 'digest-check', '--dry-run', '--no-catch-up', '--tz', 'UTC', 'nightly-check'], config, io);
    expect(err).toEqual([]);
    expect(out[0]).toMatch(/^schedule digest-check added/);
    const shaped = readScheduleFiles().entries.find((e) => e.id === 'digest-check');
    expect(shaped).toMatchObject({ pipeline: 'nightly-check', every: '30m', dryRun: true, timezone: 'UTC' });
    expect(shaped?.catchUp).toBeUndefined();
    expect(process.exitCode).toBe(saved ?? 0);
  } finally {
    pipelineClock.now = prevNow;
    process.exitCode = saved ?? 0;
    fs.rmSync(root, { recursive: true, force: true });
    clearScheduleState();
  }
});

// The kind flags and their refusals: a bare wall `--at` defaults the entry's timezone, two
// kinds on one entry refuse by name, a missing kind is usage, a bad `--id` refuses,
// `--seed`/`--param` are unknown flags, and `--arg` splits on the first `=`.
test('schedule add refuses bad kinds, ids and unknown flags, and defaults a wall time\'s zone', async () => {
  clearScheduleState();
  writeScheduleFixtures(['release-notes', 'nightly-check']);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-cli-flags-'));
  const config = { shell: { roots: [root] } };
  const saved = process.exitCode;
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
  const prevNow = pipelineClock.now;
  pipelineClock.now = () => Date.parse('2026-05-01T00:00:00.000Z');
  try {
    // A bare wall time reads on the machine's own zone, the same zone `parseEntryKind`
    // requires for a wall time.
    await runSchedule(['add', '--at', '2026-06-01 09:00', 'release-notes'], config, io);
    expect(err).toEqual([]);
    const wallId = /^schedule (\S+) added/.exec(out[0]!)?.[1] ?? '';
    expect(wallId).not.toBe('');
    const wall = readScheduleFiles().entries.find((e) => e.id === wallId);
    expect(wall?.at).toBe('2026-06-01 09:00');
    expect(wall?.timezone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');

    // `--arg` splits on the first `=`, so a value may hold one.
    out.length = 0;
    await runSchedule(['add', '--every', '1h', '--arg', 'version=1.2.3=beta', 'release-notes'], config, io);
    expect(err).toEqual([]);
    const argId = /^schedule (\S+) added/.exec(out[0]!)?.[1] ?? '';
    expect(readScheduleFiles().entries.find((e) => e.id === argId)?.args).toEqual({ version: '1.2.3=beta' });

    // Two kinds on one entry refuse by name.
    out.length = 0;
    err.length = 0;
    process.exitCode = saved ?? 0;
    await runSchedule(['add', '--at', '2026-06-01T09:00:00+03:00', '--every', '1h', 'nightly-check'], config, io);
    expect(out).toEqual([]);
    expect(err.join('\n')).toContain('more than one kind');
    expect(process.exitCode).toBe(1);

    // No kind at all: the line positional is missing, so usage refuses (exit 2).
    err.length = 0;
    process.exitCode = saved ?? 0;
    await runSchedule(['add', 'release-notes'], config, io);
    expect(err.join('\n')).toContain('Usage:');
    expect(process.exitCode).toBe(2);

    // A bad `--id` refuses in the add's own words.
    err.length = 0;
    process.exitCode = saved ?? 0;
    await runSchedule(['add', '--every', '1h', '--id', 'bad id', 'nightly-check'], config, io);
    expect(err.join('\n')).toContain('is not an id');
    expect(process.exitCode).toBe(1);

    // `--seed` and `--param` belong to no schedule flag: unknown flags, never ignored.
    for (const flag of [['--seed', 'draft'], ['--param', 'version=1']]) {
      err.length = 0;
      process.exitCode = saved ?? 0;
      await runSchedule(['add', '0 9 * * *', 'release-notes', ...flag], config, io);
      expect(err.join('\n')).toContain(`unknown flag "${flag[0]}"`);
      expect(process.exitCode).toBe(2);
    }
  } finally {
    pipelineClock.now = prevNow;
    process.exitCode = saved ?? 0;
    fs.rmSync(root, { recursive: true, force: true });
    clearScheduleState();
  }
});

// `schedule list` prints one row per entry: id, kind, pipeline, nextAt and off-by. A spent
// one-shot reads `spent`, never `not planned`; an entry with no state yet reads `not
// planned`; a blank off column leaves no gap before a broken reason.
test('schedule list prints id, kind, pipeline, next and off-by columns', async () => {
  clearScheduleState();
  writeScheduleFixtures(['release-notes', 'nightly-check']);
  const origin = { kind: 'person' as const, path: schedulesFilePath() };
  writePersonEntries([
    { id: 'digest', pipeline: 'release-notes', cron: '0 9 * * *', timezone: 'UTC', catchUp: 'once', enabled: true, origin },
    { id: 'one-shot', pipeline: 'release-notes', at: '2026-06-01T09:00:00+03:00', catchUp: 'once', enabled: true, origin },
    { id: 'waiting', pipeline: 'release-notes', at: '2026-06-02T09:00:00+03:00', catchUp: 'once', enabled: true, origin },
    { id: 'ticker', pipeline: 'nightly-check', every: '1h', catchUp: 'once', enabled: true, origin },
    { id: 'paused', pipeline: 'nightly-check', every: '3h', catchUp: 'once', enabled: true, origin },
    { id: 'file-off', pipeline: 'nightly-check', every: '2h', catchUp: 'once', enabled: false, origin },
    { id: 'missing', pipeline: 'no-such-pipeline', every: '4h', catchUp: 'once', enabled: true, origin },
  ]);
  writeScheduleState({
    digest: { nextAt: '2026-12-31T06:00:00.000Z' },
    'one-shot': { nextAt: null, spent: true },
    ticker: { nextAt: '2026-12-31T00:00:00.000Z', anchorAt: '2026-12-30T00:00:00.000Z' },
    paused: { nextAt: '2026-12-31T03:00:00.000Z' },
    'file-off': { nextAt: '2026-12-31T02:00:00.000Z' },
    missing: { nextAt: '2026-12-31T04:00:00.000Z' },
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-cli-list-'));
  const saved = process.exitCode;
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
  try {
    await runSchedule(['list'], { shell: { roots: [root] }, schedules: { disabled: ['paused'] } }, io);
    expect(err).toEqual([]);
    expect(out[0]).toBe('id  kind  pipeline  next  off-by');
    expect(out.find((l) => l.startsWith('digest  '))).toBe('digest  0 9 * * *  release-notes  2026-12-31T06:00:00.000Z');
    expect(out.find((l) => l.startsWith('one-shot  '))).toBe('one-shot  at 2026-06-01T09:00:00+03:00  release-notes  spent');
    expect(out.find((l) => l.startsWith('waiting  '))).toBe('waiting  at 2026-06-02T09:00:00+03:00  release-notes  not planned');
    expect(out.find((l) => l.startsWith('ticker  '))).toBe('ticker  every 1h  nightly-check  2026-12-31T00:00:00.000Z');
    expect(out.find((l) => l.startsWith('paused  '))).toBe('paused  every 3h  nightly-check  2026-12-31T03:00:00.000Z  you');
    expect(out.find((l) => l.startsWith('file-off  '))).toBe('file-off  every 2h  nightly-check  2026-12-31T02:00:00.000Z  file');
    expect(out.find((l) => l.startsWith('missing  '))).toBe('missing  every 4h  no-such-pipeline  2026-12-31T04:00:00.000Z  broken: no pipeline named «no-such-pipeline»');
    expect(process.exitCode).toBe(saved ?? 0);
  } finally {
    process.exitCode = saved ?? 0;
    fs.rmSync(root, { recursive: true, force: true });
    clearScheduleState();
  }
});

// Pausing and resuming call the brain's own verbs; with no daemon the same lever lands in
// the person's settings file, and the printed line names the entry.
test('schedule pause and resume call the client verbs and write the person\'s lever', async () => {
  clearScheduleState();
  writeScheduleFixtures(['release-notes']);
  writePersonEntries([{
    id: 'morning-digest', pipeline: 'release-notes', cron: '0 9 * * *', timezone: 'UTC', catchUp: 'once', enabled: true,
    origin: { kind: 'person', path: schedulesFilePath() },
  }]);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-cli-lever-'));
  const config: Record<string, unknown> = { shell: { roots: [root] } };
  const saved = process.exitCode;
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
  const calls: string[] = [];
  const client = {
    schedulePause: async (id: string) => { calls.push(`pause:${id}`); return { ok: true as const }; },
    scheduleResume: async (id: string) => { calls.push(`resume:${id}`); return { ok: true as const }; },
  };
  try {
    await runSchedule(['pause', 'morning-digest'], config, io, { client });
    expect(err).toEqual([]);
    expect(out).toEqual(['schedule morning-digest paused']);
    out.length = 0;
    await runSchedule(['resume', 'morning-digest'], config, io, { client });
    expect(err).toEqual([]);
    expect(out).toEqual(['schedule morning-digest resumed']);
    expect(calls).toEqual(['pause:morning-digest', 'resume:morning-digest']);

    // No daemon and no injected client: the same lever lands in the person's own settings.
    out.length = 0;
    clearScheduleLever();
    await runSchedule(['pause', 'morning-digest'], config, io);
    expect(err).toEqual([]);
    expect(out).toEqual(['schedule morning-digest paused']);
    const savedSettings = JSON.parse(fs.readFileSync(path.join(hostStateDir(), 'config.local.json'), 'utf8')) as { schedules?: { disabled?: string[] } };
    expect(savedSettings.schedules?.disabled).toEqual(['morning-digest']);
    out.length = 0;
    await runSchedule(['resume', 'morning-digest'], config, io);
    expect(err).toEqual([]);
    expect(out).toEqual(['schedule morning-digest resumed']);
    const after = JSON.parse(fs.readFileSync(path.join(hostStateDir(), 'config.local.json'), 'utf8')) as { schedules?: { disabled?: string[] } };
    expect(after.schedules?.disabled).toEqual([]);
    expect(process.exitCode).toBe(saved ?? 0);
  } finally {
    process.exitCode = saved ?? 0;
    fs.rmSync(root, { recursive: true, force: true });
    clearScheduleState();
  }
});

// A flag-shaped value is not a project: `-p --tz UTC` would otherwise take the next flag
// as a path, contradicting the rule that any other flag is a usage refusal.
test('a flag-shaped value after -p is a usage refusal, never a project', async () => {
  const saved = process.exitCode;
  let raises = 0;
  const deps = {
    raise: async () => { raises++; return { kind: 'failed' as const, error: 'never', log: '/state/log' }; },
    attach: async () => ({ kind: 'failed' as const, error: 'never' }),
    cwd: () => '/fallback',
    uuid: () => 'uuid-1',
  };
  const out: string[] = [];
  const err: string[] = [];
  try {
    await runPipeline(['run', 'nightly', '-p', '--tz', 'UTC'], { out: (l) => out.push(l), err: (l) => err.push(l) }, deps);
    expect(process.exitCode).toBe(2);
    expect(out).toEqual([]);
    expect(raises).toBe(0);
    expect(err.join('\n')).toContain('-p');
    expect(err.join('\n')).toContain('--tz');
  } finally {
    process.exitCode = saved ?? 0;
  }
});

// `pipeline run` is the person's manual door: a fresh `person:<uuid>` key and `source:
// person` on the wire. The CLI runs in the person's own process, so the model-shell mark is
// read here; over the socket the daemon's env is what the brain's guard would see.
test('pipeline run is the person\'s door, and a model-run process cannot use it', async () => {
  const saved = process.exitCode;
  const launches: PipelineLaunchSpec[] = [];
  const client = {
    pipelineLaunch: async (spec: PipelineLaunchSpec) => { launches.push(spec); return { ok: true as const, sessionId: 'ses_person' }; },
    closeConnection: () => {},
  };
  const deps = {
    raise: async () => ({ kind: 'running' as const, pid: 1, socket: '/state/flow-assist.sock' }),
    attach: async () => ({ kind: 'up' as const, client } as never),
    cwd: () => '/fallback',
    uuid: () => 'uuid-1',
  };
  const out: string[] = [];
  const err: string[] = [];
  try {
    await runPipeline(['run', 'nightly', '-p', '/work'], { out: (l) => out.push(l), err: (l) => err.push(l) }, deps);
    expect(err).toEqual([]);
    expect(out).toEqual(['pipeline run: started in session ses_person']);
    expect(launches).toHaveLength(1);
    expect(launches[0]).toMatchObject({
      agentFile: 'nightly', project: '/work', dedupeKey: 'person:uuid-1', source: { kind: 'person' },
    });

    // No project flag: the person's own directory is the project.
    await runPipeline(['run', 'nightly'], { out: () => {}, err: () => {} }, deps);
    expect(launches[1]!.project).toBe('/fallback');

    // A command the model runs cannot launder a person's launch through the socket.
    const modelOut: string[] = [];
    const modelErr: string[] = [];
    process.env.FLOW_ASSIST_MODEL_SHELL = '1';
    try {
      await runPipeline(['run', 'nightly'], { out: (l) => modelOut.push(l), err: (l) => modelErr.push(l) }, deps);
    } finally {
      delete process.env.FLOW_ASSIST_MODEL_SHELL;
    }
    expect(modelOut).toEqual([]);
    expect(modelErr.join('\n')).toContain('model-run process cannot start a run as the person');
    expect(process.exitCode).toBe(2);
    expect(launches).toHaveLength(2);

    // `--param` fills the file's parameters by name; the launch carries them as given.
    out.length = 0;
    await runPipeline(['run', 'nightly', '-p', '/work', '--param', 'ticket=ABC-1', '--param', 'version=2.3.0'], { out: (l) => out.push(l), err: (l) => err.push(l) }, deps);
    expect(launches[2]!.params).toEqual({ ticket: 'ABC-1', version: '2.3.0' });
    // A parameter written without a name and value is a usage refusal, never a silently
    // dropped argument.
    out.length = 0;
    err.length = 0;
    process.exitCode = saved ?? 0;
    await runPipeline(['run', 'nightly', '--param', 'ticket'], { out: (l) => out.push(l), err: (l) => err.push(l) }, deps);
    expect(process.exitCode).toBe(2);
    expect(launches).toHaveLength(3);
    expect(err.join('\n')).toContain('--param');

    // A refusal is the launch's own words on stderr, a failure exit — never a made-up session.
    const refusedOut: string[] = [];
    const refusedErr: string[] = [];
    const refusing = { pipelineLaunch: async () => ({ refused: 'pipelineLaunch: unknown agent file nightly' }), closeConnection: () => {} };
    process.exitCode = saved ?? 0;
    await runPipeline(['run', 'nightly'], { out: (l) => refusedOut.push(l), err: (l) => refusedErr.push(l) }, { ...deps, attach: async () => ({ kind: 'up' as const, client: refusing } as never) });
    expect(refusedOut).toEqual([]);
    expect(refusedErr.join('\n')).toContain('unknown agent file nightly');
    expect(process.exitCode).toBe(1);
  } finally {
    process.exitCode = saved ?? 0;
  }
});

// #186 — the TUI attaches to a daemon at another socket (`--socket`, FLOW_ASSIST_SOCKET):
// a brain on another host reached through an ssh local forward. The local daemon is
// never raised or stopped on that path.
test('parseCli: --socket names the interactive socket; a missing value or an extra word is usage', () => {
  expect(parseCli(['--socket', '/tmp/remote.sock'])).toEqual({ cmd: 'interactive', args: [], socket: '/tmp/remote.sock' });
  expect(parseCli(['--socket=/tmp/remote.sock'])).toEqual({ cmd: 'interactive', args: [], socket: '/tmp/remote.sock' });
  for (const argv of [
    ['--socket'],
    ['--socket', ''],
    ['--socket', '   '],
    ['--socket='],
    ['--socket', '/tmp/remote.sock', 'hello'],
    ['--socket=/tmp/remote.sock', 'hello'],
    // Another flag where the path belongs is a refusal, never that flag as the path.
    ['--socket', '--help'],
    ['--socket', '--allow-writes'],
  ]) {
    expect(parseCli(argv).cmd).toBe('usage');
  }
  // Once a prompt has begun, --socket is prompt text, never the flag.
  expect(parseCli(['explain', '--socket', 'x'])).toEqual({ cmd: 'prompt', args: ['explain', '--socket', 'x'] });
});

test('resolveInteractiveSocket: the flag wins over FLOW_ASSIST_SOCKET, blank means absent', () => {
  expect(resolveInteractiveSocket('/flag.sock', '/env.sock')).toBe('/flag.sock');
  expect(resolveInteractiveSocket(undefined, '/env.sock')).toBe('/env.sock');
  expect(resolveInteractiveSocket(undefined, '   ')).toBeUndefined();
  expect(resolveInteractiveSocket(undefined, undefined)).toBeUndefined();
});

test('runDaemonTuiAttached attaches and runs the TUI, and never raises a local daemon', async () => {
  const socket = '/tmp/remote.sock';
  const order: string[] = [];
  const err: string[] = [];
  const client = { closeConnection() { /* the seam */ } } as never;
  await runDaemonTuiAttached(
    socket,
    { out: (l: string) => err.push(l), err: (l: string) => err.push(l) },
    async (got) => { order.push('tui'); expect(got).toBe(client); },
    async (at) => { order.push('attach'); expect(at).toBe(socket); return { kind: 'up', client }; },
  );
  expect(order).toEqual(['attach', 'tui']);
  expect(err).toEqual([]);
});

test('runDaemonTuiAttached: a refusal names the socket instead of offering serve --stop; a failure is said', async () => {
  const before = process.exitCode;
  try {
    const socket = '/tmp/remote.sock';
    const err: string[] = [];
    let screens = 0;
    await runDaemonTuiAttached(
      socket,
      { out: (l: string) => err.push(l), err: (l: string) => err.push(l) },
      async () => { screens++; },
      async () => ({ kind: 'refused', reason: 'wire' }),
    );
    expect(screens).toBe(0);
    expect(err.join('\n')).toContain(socket);
    expect(err.join('\n')).not.toContain('serve --stop');
    expect(process.exitCode).toBe(1);

    const err2: string[] = [];
    await runDaemonTuiAttached(
      socket,
      { out: (l: string) => err2.push(l), err: (l: string) => err2.push(l) },
      async () => { screens++; },
      async () => ({ kind: 'failed', error: 'no such file or directory' }),
    );
    expect(screens).toBe(0);
    expect(err2).toEqual(['no such file or directory']);
  } finally {
    process.exitCode = before ?? 0;
  }
});
