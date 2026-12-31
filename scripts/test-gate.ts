// The gate: the host suite as FRESH-PROCESS shards (`bun run test:gate`).
//
//   bun run test:gate              # every shard, one verdict at the end
//   bun run test:gate -- --twice   # the whole suite TWICE, and the two verdicts compared
//   bun run test:gate -- --plan    # print the shards and exit (no runs)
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
// `--twice` is the load-flake certificate: a load flake shows itself as a
// DISAGREEMENT between two full passes over the same plan — green once, red
// once — and the disagreement names the shard and the test. Two passes that
// agree say what one pass says, twice. A flake is a broken test (the person's
// law): the certificate exits non-zero on a disagreement.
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
//
// The verdict also says what tree it ran: a hand writing the tree DURING a run
// makes the run a snapshot of two trees (`git status` before and after, one
// line at the end), and a tree already modified when the run starts is named
// too — the verdict belongs to the working tree, never to a commit silently.
import { spawn, spawnSync } from 'node:child_process';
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
  'src/__tests__/skill-command.e2e.test.ts': [6.64, 610],
  'src/__tests__/skills-agents.e2e.test.ts': [2.61, 353],
  'src/__tests__/skills-agents.rig.test.ts': [0.45, 98],
  'src/__tests__/skills-model.rig.test.ts': [0.87, 94],
  'src/__tests__/skills-person.rig.test.ts': [0.28, 81],
  'src/__tests__/signal-exit.e2e.test.ts': [0.51, 130],
  'src/__tests__/stream-cadence.e2e.test.ts': [1.2, 195],
  'src/__tests__/subagent-agent-model.rig.test.ts': [0.81, 116],
  'src/__tests__/subagent-agent-start.e2e.test.ts': [9.15, 603],
  'src/__tests__/subagent-agent-trust.e2e.test.ts': [3.73, 345],
  'src/__tests__/subagent-agents.e2e.test.ts': [1.62, 276],
  'src/__tests__/subagent-ask.e2e.test.ts': [13.92, 509],
  'src/__tests__/subagent-ask.rig.test.ts': [0.57, 113],
  'src/__tests__/subagent-close.e2e.test.ts': [3.06, 286],
  'src/__tests__/subagent-inbox.rig.test.ts': [1.1, 98],
  'src/__tests__/subagent-journal.rig.test.ts': [0.61, 84],
  'src/__tests__/subagent-keys.e2e.test.ts': [5.24, 314],
  'src/__tests__/subagent-leave.e2e.test.ts': [1.27, 220],
  'src/__tests__/subagent-left.rig.test.ts': [0.32, 80],
  'src/__tests__/subagent-requests-keys.e2e.test.ts': [19.3, 613],
  'src/__tests__/subagent-scroll.e2e.test.ts': [0.8, 222],
  'src/__tests__/subagent-watch.e2e.test.ts': [38.2, 703],
  'src/__tests__/tool-status.e2e.test.ts': [7.79, 240],
  'src/__tests__/tool-trail.e2e.test.ts': [2.08, 272],
  'src/__tests__/ui-frames-expect.test.ts': [0.65, 118],
  'src/__tests__/view-memory.e2e.test.ts': [17.25, 465],
  'src/__tests__/work-hint.e2e.test.ts': [0.94, 210],
  'src/__tests__/work-picker.e2e.test.ts': [20.75, 1510],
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
const PLAN_FILES = 20;
const HOG_MB = 1000;
const BOUND_MS = 240_000;
const BOUND_MB = 2000;

type Shard = { name: string; files: string[]; planS: number; planMB: number; boundMB: number };
type Fail = { file: string; test: string };
type Verdict = { shard: string; kind: string; fails: Fail[]; known: number; knownIssues: Record<string, number>; bounded: string | null; code: number };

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
    // Wall time and the heap grow with the files a shard holds: a shard's planned
    // peak is the heaviest file in it, but one process keeps its module registry
    // over every file, so the files it holds set the shard's real peak — PLAN_FILES
    // caps that count.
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

const isKnown = (f: Fail) =>
  KNOWN_REDS.find((k) => f.test === k.test && (f.file === '' || f.file.replace(/\\/g, '/') === k.file));

async function runShard(shard: Shard, index: number): Promise<Verdict & { ms: number; peakMB: number; pass: number; fail: number; tests: number; files: number }> {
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
  const knownIssues: Record<string, number> = {};
  for (const k of known) knownIssues[k!.issue] = (knownIssues[k!.issue] ?? 0) + 1;
  const kind = bounded ? 'BOUNDED' : code === 0 ? 'pass' : real.length ? 'RED' : known.length ? 'known red' : 'red';
  console.log(
    `shard ${String(index).padStart(2)}  ${kind.padEnd(10)} ${String(held.files).padStart(3)} files  ` +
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
  return { shard: shard.name, kind, fails: real, known: known.length, knownIssues, bounded, code, ms, peakMB, pass: held.pass, fail: held.fail, tests: held.tests, files: held.files };
}

// What `git status` says right now — the working tree, porcelain, one string.
function treeState(): string | null {
  try {
    const r = spawnSync('git', ['status', '--porcelain'], { encoding: 'utf8' });
    return r.status === 0 ? r.stdout : null;
  } catch { return null; }
}

async function runPass(shards: Shard[], label: string): Promise<Array<Verdict & { ms: number; peakMB: number; pass: number; fail: number; tests: number; files: number }>> {
  const started = Date.now();
  const out: Array<Verdict & { ms: number; peakMB: number; pass: number; fail: number; tests: number; files: number }> = [];
  let index = 0;
  for (const s of shards) { index += 1; out.push(await runShard(s, index)); }
  // The honest verdict: known reds counted apart per ledger entry, real reds named,
  // nothing blended.
  const knownByIssue = new Map<string, number>();
  for (const v of out) for (const [issue, n] of Object.entries(v.knownIssues)) knownByIssue.set(issue, (knownByIssue.get(issue) ?? 0) + n);
  const realTotal = out.flatMap((v) => v.fails);
  const bounded = out.filter((v) => v.bounded);
  console.log('');
  console.log(`${label} total ${(Date.now() - started) / 1000 < 60 ? `${((Date.now() - started) / 1000).toFixed(0)}s` : `${((Date.now() - started) / 60000).toFixed(1)}min`}`);
  // Each ledger line says its OWN count — two entries failing once each print two lines
  // of one, never one line of two.
  for (const k of KNOWN_REDS) {
    const n = knownByIssue.get(k.issue) ?? 0;
    if (n) console.log(`${n} known red: ${k.issue} — ${k.why} — counted apart, never blended`);
  }
  if (bounded.length) for (const v of bounded) console.log(`BOUNDED: ${v.shard} ${v.bounded!}`);
  return out;
}

// One run's verdict lines — the strings two passes must AGREE on: a shard's own
// verdict and the name of every fail in it, known or real.
function verdictLines(results: Array<Verdict>): string[] {
  const lines: string[] = [];
  for (const v of results) {
    lines.push(`${v.shard}: ${v.kind}`);
    for (const f of [...v.fails].sort((a, b) => `${a.file} ${a.test}` < `${b.file} ${b.test}` ? -1 : 1)) lines.push(`  RED (${f.file || '?'}) ${f.test}`);
    if (v.bounded) lines.push(`  ${v.bounded}`);
  }
  return lines;
}

async function main(): Promise<void> {
  const files = testFiles();
  const shards = planShards(files);
  if (process.argv.includes('--plan')) {
    for (const s of shards) console.log(`${s.name.padEnd(28)} ${String(s.files.length).padStart(3)} files  plan ${s.planS.toFixed(0)}s  peak ${s.planMB.toFixed(0)}MB (bound ${s.boundMB}MB)  first: ${path.basename(s.files[0]!)}`);
    console.log(`${files.length} files in ${shards.length} shards`);
    return;
  }
  // The tree it runs is named, never assumed: a tree already modified at the start
  // says so, and one written DURING the run says the run is a snapshot.
  const treeBefore = treeState();
  if (treeBefore !== null && treeBefore.trim()) {
    const paths = treeBefore.trim().split('\n');
    const untracked = paths.filter((l) => l.startsWith('??')).length;
    console.log(`note: the working tree is not clean before the run (${paths.length} paths, ${untracked} untracked) — the verdict runs the working tree, not a commit`);
  }
  const passes = process.argv.includes('--twice') ? 2 : 1;
  console.log(`test:gate — ${files.length} files as ${shards.length} fresh-process shards, ${passes} pass${passes > 1 ? 'es' : ''} (bound ${BOUND_MS / 1000}s wall per shard; memory to each shard's measured plan, floor ${BOUND_MB}MB)`);
  const runs: Array<Array<Verdict & { ms: number; peakMB: number; pass: number; fail: number; tests: number; files: number }>> = [];
  for (let i = 0; i < passes; i++) runs.push(await runPass(shards, passes > 1 ? `pass ${i + 1}:` : ''));

  const treeAfter = treeState();
  if (treeBefore !== null && treeAfter !== null && treeAfter !== treeBefore) {
    console.log("the tree was modified during the run — the run's verdict is a snapshot");
  }

  // The certificate: two passes over the same plan must say the same verdicts. A
  // disagreement is the flake, named where it hid — per shard, per test.
  if (runs.length > 1) {
    const [a, b] = [verdictLines(runs[0]!), verdictLines(runs[1]!)];
    const same = a.length === b.length && a.every((line, i) => line === b[i]);
    console.log('');
    if (same) {
      const reds = runs[0]!.filter((v) => v.fails.length);
      console.log(`the runs agree: ${runs[0]!.length} shards, both passes say the same verdicts${reds.length ? ` (${reds.flatMap((v) => v.fails.map((f) => `${f.file || '?'} — ${f.test}`)).join('; ')} in both)` : ''}`);
    } else {
      console.log('the runs DISAGREE — a flake shows itself here:');
      const at = new Map(a.map((line) => [line, true]));
      const bt = new Map(b.map((line) => [line, true]));
      for (const line of a) if (!bt.has(line)) console.log(`  pass 1 only: ${line}`);
      for (const line of b) if (!at.has(line)) console.log(`  pass 2 only: ${line}`);
      console.log('  (a flake is a broken test: the wait it trusts is a debt — see the blind-sleep ledger)');
    }
  }

  // One verdict at the end, from the LAST pass (a flake's disagreement is said
  // above and fails the gate too): real reds named, known reds counted apart.
  const last = runs[runs.length - 1]!;
  const realTotal = last.flatMap((v) => v.fails);
  const bounded = last.filter((v) => v.bounded);
  const mystery = last.filter((v) => v.code !== 0 && !v.fails.length && !v.known && !v.bounded);
  const disagree = runs.length > 1 && verdictLines(runs[0]!).join('\n') !== verdictLines(runs[1]!).join('\n');
  if (realTotal.length || bounded.length || mystery.length || disagree) {
    for (const f of realTotal) console.log(`RED: (${f.file || '?'}) ${f.test}`);
    for (const v of mystery) console.log(`RED: shard ${v.shard} exited ${v.code} with no fail line parsed — its own words are printed above`);
    if (disagree) console.log('RED: the two passes disagree (named above) — a load flake, which is a broken test');
    console.log('the gate FAILED');
    process.exit(1);
  }
  console.log('the gate passed' + (last.some((v) => v.known) ? ' — with the known reds above' : ''));
}

await main();
