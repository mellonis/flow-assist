// The gate: the host suite as FRESH-PROCESS shards (`bun run test:gate`).
//
//   bun run test:gate            # every shard, one verdict at the end
//   bun run test:gate -- --plan  # print the shards and exit (no runs)
//
// One `bun test` process over the whole suite is an endless test: the module
// registry is shared, heap accumulates across 415 files, and the run's RSS
// sawtooths to a several-GB peak until the machine's memorystatus kills it —
// exit 137, no summary, about a minute before the finish line. Each shard here
// is its own process with its own module registry and its own exit code, and
// the registry resets at every boundary. A shard is bounded in wall time and
// peak RSS: the runner kills a shard over its bound — only ever a process it
// spawned itself — and fails it by name. An endless shard is a broken shard.
//
// The plan is measured sizing: the cost table below is per-file standalone
// wall seconds / peak RSS where they were measured; the rest estimate at
// DEFAULT. Files run in sorted order (the order a single `bun test` walks
// them, so a flake stays reproducible), packed into shards of at most PLAN_S
// planned seconds / PLAN_MB megabytes; a known hog (HOG_S or HOG_MB) takes a
// shard of its own. A shard that beats its estimates meets the bound, which is
// the runner's word: "shard X exceeded Ns/Mb".
//
// The verdict counts known reds apart from everything else — never "2 fails"
// blending a known red with a new one. The ledger is one file/one test, and a
// fail on any other line is a real red.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// The known-red ledger: file → test title. Everything else is a real red and
// fails the gate. #156: the plugin panel's rows() is also read by the drawing
// that follows any mouse press, so a no-op click's zero-cost promise is not
// what the run settles at; the pinned discipline and the press's redraw have
// to meet before this line goes.
const KNOWN_REDS: Array<{ issue: string; file: string; test: string; why: string }> = [
  {
    issue: '#156',
    file: 'src/__tests__/plugin-chat-command.e2e.test.ts',
    test: "a click on a row of a panel that does not follow moves the cursor without reading the plugin's rows",
    why: 'a no-op click on a plugin panel still costs one rows() read (the press-log redraw vs read-at-every-draw)',
  },
];

const ROOTS = ['packages', 'scripts', 'src'];

// Wall seconds / peak RSS (MB) measured standalone, one fresh process per file.
// Anything absent estimates at DEFAULT.
const DEFAULT: [number, number] = [5, 250];
const COST: Record<string, [number, number]> = {
  'packages/wire/src/__tests__/third-party.test.ts': [0.36, 79],
  'src/__tests__/binary.test.ts': [0.3, 63],
  'src/__tests__/brain-daemon.rig.test.ts': [80, 82],
  'src/__tests__/compact-handoff.e2e.test.ts': [10.62, 241],
  'src/__tests__/conversation-reset.e2e.test.ts': [2.92, 240],
  'src/__tests__/criterion.test.ts': [2.94, 1516],
  'src/__tests__/diff-panel.e2e.test.ts': [67, 578],
  'src/__tests__/images.test.ts': [0.06, 43],
  'src/__tests__/journal.rig.test.ts': [2.47, 146],
  'src/__tests__/log-help.e2e.test.ts': [11.24, 343],
  'src/__tests__/markup-as-text.e2e.test.ts': [0.84, 179],
  'src/__tests__/pager.e2e.test.ts': [11.32, 417],
  'src/__tests__/plugin-call.e2e.test.ts': [1.45, 70],
  'src/__tests__/plugin-chat-command.e2e.test.ts': [8, 397],
  'src/__tests__/plugin-events.e2e.test.ts': [1.36, 154],
  'src/__tests__/remote-transports.e2e.test.ts': [4.41, 145],
  'src/__tests__/serve-stop.e2e.test.ts': [1.1, 73],
  'src/__tests__/shell-background.rig.test.ts': [14.5, 98],
  'src/__tests__/shell-person.e2e.test.ts': [22.56, 2533],
  'src/__tests__/signal-exit.e2e.test.ts': [0.51, 130],
  'src/__tests__/stream-cadence.e2e.test.ts': [1.2, 195],
  'src/__tests__/subagent-requests-keys.e2e.test.ts': [19.3, 613],
  'src/__tests__/subagent-scroll.e2e.test.ts': [0.8, 222],
  'src/__tests__/subagent-watch.e2e.test.ts': [32.62, 644],
  'src/__tests__/tool-status.e2e.test.ts': [7.79, 240],
  'src/__tests__/tool-trail.e2e.test.ts': [2.08, 272],
  'src/__tests__/ui-frames-expect.test.ts': [0.65, 118],
  'src/__tests__/work-hint.e2e.test.ts': [0.97, 209],
  'src/__tests__/work-picker.e2e.test.ts': [14.5, 968],
  'src/assistant/__tests__/leak-counts.test.ts': [0.1, 65],
  'src/assistant/__tests__/working-tree.test.ts': [15.36, 73],
  'src/server/__tests__/daemon-detach.test.ts': [0.83, 66],
  'src/server/__tests__/pipeline-live.test.ts': [0.48, 74],
};

// What a shard plans for and what it may never cross. The packer fills shards
// to PLAN; the bound is the runner's word — over it the shard is killed (only
// what the runner spawned) and failed by name.
const PLAN_S = 150;
const PLAN_MB = 1200;
const PLAN_FILES = 30;
const HOG_MB = 1000;
const BOUND_MS = 240_000;
const BOUND_MB = 2000;

type Shard = { name: string; files: string[]; planS: number; planMB: number; boundMB: number };

function testFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'dist') walk(p); continue; }
      if (/\.test\.(ts|tsx)$/.test(e.name)) out.push(p);
    }
  };
  for (const root of ROOTS) if (fs.existsSync(root)) walk(root);
  return out.sort();
}

// The plan: packages, scripts and src/assistant whole; everything else in file
// order packed by the measured sizing. A known hog takes a shard of its own.
function planShards(files: string[]): Shard[] {
  const byRoot = (f: string, root: string) => f === root || f.startsWith(`${root}${path.sep}`);
  const cost = (f: string): [number, number] => COST[f.replace(/\\/g, '/')] ?? DEFAULT;
  const shards: Shard[] = [];
  const one = (name: string, list: string[]): void => {
    if (!list.length) return;
    let s = 0, mb = 0;
    for (const f of list) { const [fs_, fmb] = cost(f); s += fs_; mb = Math.max(mb, fmb); }
    // A shard's memory bound keeps the shared floor and never contradicts the
    // plan: a hog sized at 2,533 MB is bound above its own measured peak (the
    // debt is named in the table), and every ordinary shard keeps the floor. A
    // shard that grows past its own sizing meets its bound and is failed.
    shards.push({ name, files: list, planS: s, planMB: mb, boundMB: Math.max(BOUND_MB, Math.ceil((mb + 500) / 250) * 250) });
  };
  one('packages', files.filter((f) => byRoot(f, 'packages')));
  one('scripts', files.filter((f) => byRoot(f, 'scripts')));
  one('src/assistant', files.filter((f) => f.startsWith(`src${path.sep}assistant${path.sep}`)));
  const rest = files.filter((f) => !byRoot(f, 'packages') && !byRoot(f, 'scripts') && !f.startsWith(`src${path.sep}assistant${path.sep}`));
  let bucket: string[] = [];
  let bucketS = 0, bucketMB = 0, seq = 0;
  const flush = (): void => {
    if (!bucket.length) return;
    seq += 1;
    one(`src-rest ${seq}`, bucket);
    bucket = []; bucketS = 0; bucketMB = 0;
  };
  for (const f of rest) {
    const [s, mb] = cost(f);
    // Wall time adds up across a shard's files; peak RSS does not — a shard's
    // peak rides the heaviest file in it, not the sum of their peaks.
    if (mb >= HOG_MB) {
      flush();
      seq += 1;
      one(`${f} (known hog)`, [f]);
      continue;
    }
    if (bucket.length && (bucketS + s > PLAN_S || Math.max(bucketMB, mb) > PLAN_MB || bucket.length >= PLAN_FILES)) flush();
    bucket.push(f); bucketS += s; bucketMB = Math.max(bucketMB, mb);
  }
  flush();
  return shards;
}

type Fail = { file: string; test: string };
// bun prints no per-test lines when passing — only its summary totals — and a
// `(fail)` line is attributed by the section header above it, or by the stack
// path under it when the file printed nothing before failing.
function parseOutput(text: string): { fails: Fail[]; pass: number; fail: number; tests: number; files: number } {
  const fails: Fail[] = [];
  const lines = text.split('\n');
  let file = '', pass = 0, fail = 0, tests = 0, files = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const head = line.match(/^((?:src|packages|scripts)\S*\.(?:test|spec)\.[tj]sx?):$/);
    if (head) { file = head[1]!; continue; }
    const bad = line.match(/^\(fail\) (.*) \[/);
    if (bad) {
      let at = file;
      if (!at) {
        for (let j = i + 1; j < Math.min(lines.length, i + 40); j++) {
          const s = lines[j]!.match(/\(((?:src|packages|scripts)\/\S+\.test\.[tj]sx?):\d+\)/);
          if (s) { at = s[1]!; break; }
        }
      }
      fails.push({ file: at, test: bad[1]! });
      fail += 1;
      continue;
    }
    const ok = line.match(/^\s*(\d+) pass$/);
    if (ok) { pass = Number(ok[1]); continue; }
    const no = line.match(/^\s*(\d+) fail$/);
    if (no && Number(no[1]) > 0) continue;
    const ran = line.match(/^Ran (\d+) tests across (\d+) files?/);
    if (ran) { tests = Number(ran[1]); files = Number(ran[2]); }
  }
  return { fails, pass, fail, tests, files };
}

const isKnown = (f: Fail): string | undefined =>
  KNOWN_REDS.find((k) => f.test === k.test && (f.file === '' || f.file.replace(/\\/g, '/') === k.file))?.why;

async function runShard(shard: Shard, index: number): Promise<void> {
  const started = Date.now();
  const child = spawn('bun', ['test', ...shard.files], { stdio: ['ignore', 'pipe', 'pipe'] });
  // The runner kills only what it spawned: this pid, over either bound — a shard
  // that will not end, or that blows its own memory plan, is a broken shard, said
  // as the bound it beat.
  let bounded: string | null = null;
  const killIt = (): void => {
    child.kill('SIGTERM');
    setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* already gone */ } }, 5_000).unref();
  };
  let peakKB = 0;
  const sampler = setInterval(() => {
    if (child.pid === undefined) return;
    try {
      const r = spawn('ps', ['-o', 'rss=', '-p', String(child.pid)], { stdio: ['ignore', 'pipe', 'ignore'] });
      let text = '';
      r.stdout?.on('data', (d: Buffer) => { text += d.toString(); });
      // The peak is read at the sample's own arrival, not before it — and the
      // memory bound kills at that same arrival, as the wall bound does.
      r.on('exit', () => {
        const n = parseInt(text.trim(), 10);
        if (Number.isNaN(n)) return;
        if (n > peakKB) peakKB = n;
        if (n > shard.boundMB * 1024 && child.exitCode === null && bounded === null) {
          bounded = `exceeded ${shard.boundMB}Mb`;
          killIt();
        }
      });
    } catch { /* the sample is a nicety; the verdict does not need it */ }
  }, 500);
  let out = '';
  child.stdout?.on('data', (d: Buffer) => { out += d.toString(); });
  child.stderr?.on('data', (d: Buffer) => { out += d.toString(); });
  const bound = setTimeout(() => {
    bounded = `exceeded ${Math.round(BOUND_MS / 1000)}s`;
    killIt();
  }, BOUND_MS);
  const code: number = await new Promise((resolve) => child.on('exit', (c) => resolve(c ?? -1)));
  clearTimeout(bound);
  clearInterval(sampler);
  const ms = Date.now() - started;
  const held = parseOutput(out);
  const peakMB = Math.round(peakKB / 1024);
  if (peakMB > shard.boundMB) bounded = bounded ?? `exceeded ${shard.boundMB}Mb`;
  const known = held.fails.map((f) => isKnown(f)).filter(Boolean);
  const real = held.fails.filter((f) => !isKnown(f));
  const verdict = bounded ? 'BOUNDED' : code === 0 ? 'pass' : real.length ? 'RED' : known.length ? 'known red' : 'red';
  console.log(
    `shard ${String(index).padStart(2)}  ${verdict.padEnd(10)} ${String(held.files).padStart(3)} files  ` +
    `${String(held.tests).padStart(5)} tests  ${String(held.pass).padStart(5)} pass  ${String(held.fail).padStart(2)} fail  ` +
    `${(ms / 1000).toFixed(1).padStart(6)}s  ${String(peakMB).padStart(5)}MB  exit ${code}  ${shard.name}`,
  );
  if (bounded) console.log(`        ↳ shard ${shard.name} ${bounded} — killed (the runner spawns and kills only its own)`);
  if (real.length) {
    for (const f of real) console.log(`        ↳ (${f.file || '?'}) ${f.test}`);
    // A failing shard is named in its own words: the tail it printed.
    console.log(`        ↳ ${out.trimEnd().split('\n').slice(-6).join('\n        ↳ ')}`);
  } else if (code !== 0 && !held.fails.length) {
    // A shard that failed without a parsed fail line (a crash, an error between
    // tests) is named in its own words all the same.
    console.log(`        ↳ shard ${shard.name} exited ${code} saying:`);
    console.log(`        ↳ ${out.trimEnd().split('\n').slice(-8).join('\n        ↳ ')}`);
  }
  Object.assign(shard as object, { code, real, known: known.length, bounded, ms, peakMB });
}

async function main(): Promise<void> {
  const files = testFiles();
  const shards = planShards(files);
  if (process.argv.includes('--plan')) {
    for (const s of shards) console.log(`${s.name.padEnd(28)} ${String(s.files.length).padStart(3)} files  plan ${s.planS.toFixed(0)}s  peak ${s.planMB.toFixed(0)}MB (bound ${s.boundMB}MB)  first: ${path.basename(s.files[0]!)}`);
    console.log(`${files.length} files in ${shards.length} shards`);
    return;
  }
  console.log(`test:gate — ${files.length} files as ${shards.length} fresh-process shards (bound ${BOUND_MS / 1000}s wall per shard; memory to each shard's measured plan, floor ${BOUND_MB}MB)`);
  const started = Date.now();
  let index = 0;
  for (const s of shards) { index += 1; await runShard(s, index); }
  // The honest verdict: known reds counted apart, real reds named, nothing blended.
  const knownTotal = shards.reduce((n, s) => n + ((s as Shard & { known?: number }).known ?? 0), 0);
  const realTotal = shards.flatMap((s) => (s as Shard & { real?: Fail[] }).real ?? []);
  const bounded = shards.filter((s) => (s as Shard & { bounded?: string | null }).bounded);
  console.log('');
  console.log(`total ${(Date.now() - started) / 1000 < 60 ? `${((Date.now() - started) / 1000).toFixed(0)}s` : `${((Date.now() - started) / 60000).toFixed(1)}min`}`);
  if (knownTotal) for (const k of KNOWN_REDS) console.log(`${knownTotal} known red: ${k.issue} — ${k.why} — counted apart, never blended`);
  if (bounded.length) for (const s of bounded) console.log(`BOUNDED: ${s.name} ${(s as Shard & { bounded: string }).bounded}`);
  const mystery = shards.filter((s) => {
    const r = s as Shard & { code?: number; real?: Fail[]; known?: number; bounded?: string | null };
    return r.code !== undefined && r.code !== 0 && !(r.real ?? []).length && !r.known && !r.bounded;
  });
  if (realTotal.length || bounded.length || mystery.length) {
    for (const f of realTotal) console.log(`RED: (${f.file || '?'}) ${f.test}`);
    for (const s of mystery) console.log(`RED: shard ${s.name} exited ${(s as Shard & { code: number }).code} with no fail line parsed — its own words are printed above`);
    console.log('the gate FAILED');
    process.exit(1);
  }
  console.log('the gate passed' + (knownTotal ? ' — with the known reds above' : ''));
}

await main();
