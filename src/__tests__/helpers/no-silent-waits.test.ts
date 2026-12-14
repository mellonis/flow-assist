// A fixture that waits by hopping and gives up quietly reads as success: the assertion
// after it fails on a frame nobody can connect to the wait that actually gave up, or —
// worse — passes on something the wait never reached. Every wait is the shared
// `settleUntil` (helpers/scripted.ts), which throws and names itself. This test is the
// tripwire: a hop loop anywhere in the trees the suite runs, or a local waiter under one
// of the suite's names that does not delegate, fails it by file name.
//
// A blind sleep is the same debt with a slower clock: a `setTimeout(r, N)` the test
// awaits, or a call into a wait helper — it can only lie (too short flakes, too long
// costs). The law: a blind sleep is a debt → a condition-based wait (the shared
// `settleUntil` family) or a named justified bound with a FAILING end; a poll that gives
// up must FAIL LOUDLY, never pass green. Every blind sleep in the suite is NAMED in the
// ledger below — its file's count and why it stands — so the debt is an accounting the
// gate checks, not a slow-train of new sleeps a hand never hears about. A count that
// grows is a new debt to convert or name; a count that shrinks is a ledger that lies.
//
// A bounded OBSERVATION is not a wait: a probe returning a boolean that its caller
// asserts (`heldWithin`) claims nothing beyond what it returns, and the delegation rule
// exempts it by its `Promise<boolean>`.
import { expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

const helpers = import.meta.dir;
const src = path.resolve(helpers, '../..');
const root = path.resolve(src, '..');
const self = path.resolve(helpers, 'no-silent-waits.test.ts');

// The trees the acceptance command runs (`bun test ./src ./scripts ./packages`): a hop
// loop in a script is no less silent for having no test beside it.
const TREES = ['src', 'scripts', 'packages'].map((d) => path.join(root, d));

function filesUnder(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') filesUnder(full, out);
    } else if (entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

const text = (f: string) => fs.readFileSync(f, 'utf8');
const rel = (f: string) => path.relative(root, f);
const lineAt = (t: string, index: number) => t.slice(0, index).split('\n').length;

// The braced block opening at `brace`.
function braced(t: string, brace: number): string {
  let depth = 0;
  for (let i = brace; i < t.length; i++) {
    if (t[i] === '{') depth++;
    else if (t[i] === '}' && --depth === 0) return t.slice(brace, i + 1);
  }
  return t.slice(brace);
}

// A definition's body: an arrow's expression (to the end of its line) or its braced block;
// a method's block. An object literal in an arrow body is not the body.
function bodyOf(t: string, from: number, method: boolean, openingBrace: number): string {
  if (method) return braced(t, openingBrace);
  const arrow = t.indexOf('=>', from);
  const lineEnd = t.indexOf('\n', from);
  if (arrow < 0 || (lineEnd >= 0 && lineEnd < arrow)) return t.slice(from, lineEnd < 0 ? undefined : lineEnd);
  const after = arrow + 2;
  const end = t.indexOf('\n', after);
  const rest = t.slice(after, end < 0 ? undefined : end);
  const first = rest.search(/\S/);
  // A block body starts with `{`; anything else is an expression, and an object literal
  // in it (`{ ms }`) is a value, not the body.
  if (first < 0 || rest[first] !== '{') return rest;
  return braced(t, after + first);
}

test('no test waits in a hop loop that cannot fail', () => {
  // A loop whose body is a settle hop and nothing else, whatever its bound or counter.
  // The shape takes every spelling a local copy had: `for (let i = 0; i < n && !ok(); i++)
  // await settle(1)`, the braced form, another counter's name, `for (const x of …)`.
  const hop = [
    /for \([^\n]*\)\s*await settle\(/,
    /for \([^\n]*\)\s*\{\s*await settle\([^;]*\);\s*\}/,
    /while \([^\n]*\)\s*await settle\(/,
    /while \([^\n]*\)\s*\{\s*await settle\([^;]*\);\s*\}/,
    // And the clock bound, which hides the same give-up behind `while (Date.now() < end)`.
    /while \(\s*Date\.now\(\)[^\n]*\)\s*\{[^}]{0,300}await settle\(/,
  ];
  const offenders = TREES.flatMap((dir) => filesUnder(dir))
    .filter((f) => f !== self)
    .filter((f) => hop.some((re) => re.test(text(f))))
    .map(rel);
  expect(offenders).toEqual([]);
});

test('a local waiter delegates to the shared one, so its give-up names itself', () => {
  // A local waiter is a const arrow or an object method that takes a CONDITION — the
  // suite's name for it varies (`settleUntil`, `until`, `settleReal`), its signature does
  // not. A sleep helper (`wait(ms)`) waits for nothing and is not one.
  const names = 'settleUntil|until|wait|waitFor|heldWithin|settleReal';
  const condition = /\(\s*(?:ui[^,]*,\s*)?(?:ok|cond):\s*\(\)\s*=>\s*boolean/;
  const observation = /Promise<boolean>/;
  const definitions = [
    { re: new RegExp(`(?:^|\\n)(?:export\\s+)?const\\s+(${names})\\s*=`, 'g'), method: false },
    // A method's parameters may nest one level (`ok: () => boolean`).
    { re: new RegExp(`(?:^|\\n)\\s+(?:async\\s+)?(${names})\\s*\\((?:[^()]|\\([^()]*\\))*\\)\\s*(?::[^{]+)?\\{`, 'g'), method: true },
  ];
  const offenders: string[] = [];
  for (const f of filesUnder(path.join(src, '__tests__'))) {
    // The shared wait itself: its own give-up is the one every other waiter borrows.
    if (f === self || f === path.join(helpers, 'scripted.ts')) continue;
    const t = text(f);
    for (const { re, method } of definitions) {
      for (const m of t.matchAll(re)) {
        const whole = m[0];
        const at = (m.index ?? 0) + whole.length;
        // The signature only: a neighbouring definition's parameters are not this one's.
        const after = method ? at : t.indexOf('=>', at);
        const signature = t.slice(m.index ?? 0, after > at ? after : at);
        if (!condition.test(signature) || observation.test(signature)) continue;
        const body = bodyOf(t, at, method, at - 1);
        if (!/settleUntil(?:Shared)?\(/.test(body)) offenders.push(`${rel(f)}:${lineAt(t, m.index ?? 0)}`);
      }
    }
  }
  expect(offenders).toEqual([]);
});

// ── the blind-sleep ledger ────────────────────────────────────────────────────
// A blind sleep is a taken wait with a fixed delay: an awaited artificial delay
// (`new Promise((r) => setTimeout(r, N))`) or a call into a wait helper (`await wait(350)`,
// `sleep`, `sleepFor`, `Bun.sleep`). A helper's own DEFINITION is not a taken wait — its
// call sites are. What the suite counts: every test file of the trees the gate runs, plus
// this helpers directory (a fixture's wait is the suite's wait), minus scripted.ts, the
// home of the shared idiom itself.

const SLEEP_CALL = /\bawait\s+(?:Bun\.)?(?:sleep|sleepFor|wait)\(/g;
const SLEEP_INLINE = /await\s+new Promise(?:<[^>]*>)?\(\s*\(\s*[\w$]+\s*\)\s*=>\s*setTimeout\(\s*[\w$]+\s*,/g;

function blindSleeps(f: string): number {
  const text = fs.readFileSync(f, 'utf8');
  let n = 0;
  for (const line of text.split('\n')) {
    n += (line.match(SLEEP_CALL) ?? []).length + (line.match(SLEEP_INLINE) ?? []).length;
  }
  return n;
}

function sleepFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== 'node_modules') sleepFiles(full, out); continue; }
    const testFile = entry.name.endsWith('.test.ts') || entry.name.endsWith('.test.tsx');
    const fixture = full.startsWith(path.join(src, '__tests__', 'helpers')) && entry.name.endsWith('.ts');
    if ((testFile || fixture) && full !== path.join(helpers, 'scripted.ts')) out.push(full);
  }
  return out;
}

// file → its blind sleeps and why they stand. Every row is a named debt: a bound over a
// real clock or process whose END fails loudly (the assert or throw that follows), an
// absence window (proving nothing happened takes a window — the assert is its end), a
// bounded observation probe its caller asserts, or an act loop (keys move the state the
// line reads) whose assert reads its own condition. A row may shrink when the debt is
// converted to `settleUntil`; it may grow only by a hand that names the new debt here.
const SLEEP_DEBT: Record<string, { sleeps: number; why: string }> = {
  'packages/remote/src/__tests__/peer.test.ts': { sleeps: 1, why: "the peer's socket answer on a real clock — its expect is the failing end" },
  'packages/remote/src/__tests__/plugin.test.ts': { sleeps: 2, why: "a remote plugin's bun starts on its own clock — its expect is the failing end" },
  'packages/remote/src/__tests__/serve.test.ts': { sleeps: 8, why: 'socket readiness, a shutdown race and an idle timer on a real clock — listeningOn throws and the rest assert at their ends' },
  'packages/wire/src/__tests__/third-party.test.ts': { sleeps: 2, why: 'third-party fixture processes on their own clock — its expects are the failing ends' },
  'src/__tests__/answer-child.rig.test.ts': { sleeps: 1, why: 'the child’s answer delivery settle — its assert is the failing end' },
  'src/__tests__/ask-user.e2e.test.ts': { sleeps: 2, why: 'the question’s draw settle and one absence window — the asserts after are their ends' },
  'src/__tests__/background-inbox.e2e.test.ts': { sleeps: 1, why: "the follow-up turn's end on a real clock — its assert is the failing end" },
  'src/__tests__/background.rig.test.ts': { sleeps: 2, why: "the task's run settle — its assert is the failing end" },
  'src/__tests__/brain-daemon.rig.test.ts': { sleeps: 7, why: 'waits on the daemon path — a real process, a real socket and an HTTP stub on their own clock (the stale-answer test names its REAL_PATH budget) — asserts after' },
  'src/__tests__/chat-modes.e2e.test.ts': { sleeps: 1, why: 'the mode redraw settle — its assert is the failing end' },
  'src/__tests__/chat.e2e.test.ts': { sleeps: 1, why: 'the chat cadence redraw settle — its assert is the failing end' },
  'src/__tests__/copy.e2e.test.ts': { sleeps: 1, why: 'the clipboard hook settle — its assert is the failing end' },
  'src/__tests__/diff-panel.e2e.test.ts': { sleeps: 1, why: 'the panel redraw settle — its assert is the failing end' },
  'src/__tests__/exit.rig.test.ts': { sleeps: 7, why: 'process settles over real children (gone is the bounded probe its callers assert)' },
  'src/__tests__/helpers/conversation.ts': { sleeps: 1, why: "the rig's idle settle after a turn's end" },
  'src/__tests__/helpers/late-exit-host.ts': { sleeps: 1, why: "a fixture child's start poll — gives up with exit 3, its own loud end" },
  'src/__tests__/interactive.e2e.test.ts': { sleeps: 1, why: "the interactive script's own clock — its assert is the failing end" },
  'src/__tests__/journal.rig.test.ts': { sleeps: 1, why: 'the journal write settle — its assert is the failing end' },
  'src/__tests__/leave-busy-config.e2e.test.ts': { sleeps: 3, why: 'the leave settle over a working turn — its assert is the failing end' },
  'src/__tests__/leave-busy.e2e.test.ts': { sleeps: 7, why: 'the leave/busy settle family over real processes — asserts after' },
  'src/__tests__/live-views.e2e.test.ts': { sleeps: 2, why: 'the live-view redraw settles — asserts after' },
  'src/__tests__/mcp.e2e.test.ts': { sleeps: 1, why: "the mcp server's connect is polled as the chat is scrolled (end) — an act loop whose assert reads the same condition" },
  'src/__tests__/one-shot-conversation.e2e.test.ts': { sleeps: 1, why: "the one-shot's child settle — its assert is the failing end" },
  'src/__tests__/peer-delivery.rig.test.ts': { sleeps: 5, why: 'absence windows ("past the inbox retry"): proving a landing did NOT happen needs a window — the asserts after are the ends' },
  'src/__tests__/perf.e2e.test.ts': { sleeps: 1, why: 'the perf sample window — its assert is the failing end' },
  'src/__tests__/plugin-events.e2e.test.ts': { sleeps: 2, why: "the plugin's events settle — asserts after" },
  'src/__tests__/queue-mid-turn.rig.test.ts': { sleeps: 1, why: 'the queue settle — its assert is the failing end' },
  'src/__tests__/serve-stop.e2e.test.ts': { sleeps: 1, why: "the daemon's stop settle — its assert is the failing end" },
  'src/__tests__/session-picker.e2e.test.ts': { sleeps: 1, why: 'the picker redraw settle — its assert is the failing end' },
  'src/__tests__/sessions.e2e.test.ts': { sleeps: 2, why: 'restart settles — asserts after' },
  'src/__tests__/shell-background.rig.test.ts': { sleeps: 1, why: "the background job's output settle — its assert is the failing end" },
  'src/__tests__/shell-job.rig.test.ts': { sleeps: 3, why: 'process settles beside gone/heldWithin (the bounded probes their callers assert)' },
  'src/__tests__/shell-mode.e2e.test.ts': { sleeps: 1, why: 'the mode redraw settle — its assert is the failing end' },
  'src/__tests__/shell-person.e2e.test.ts': { sleeps: 2, why: "the child's answer arrival on a real clock — asserts after" },
  'src/__tests__/shell.e2e.test.ts': { sleeps: 4, why: 'absence windows ("nothing was made") and the !command settle — the asserts after are the ends' },
  'src/__tests__/status-panel.e2e.test.ts': { sleeps: 1, why: 'the panel redraw settle — its assert is the failing end' },
  'src/__tests__/stdin-from.e2e.test.ts': { sleeps: 2, why: 'the pipe result settle and one absence window — asserts after' },
  'src/__tests__/stream-cadence.e2e.test.ts': { sleeps: 1, why: 'the stream cadence is the subject: the window is the measure and its assert is the end' },
  'src/__tests__/subagent-ask.rig.test.ts': { sleeps: 1, why: 'the ask delivery settle — its assert is the failing end' },
  'src/__tests__/subagent-journal.rig.test.ts': { sleeps: 5, why: 'the journal row settles — asserts after' },
  'src/__tests__/subagent-left.rig.test.ts': { sleeps: 2, why: 'the left/kept settle — asserts after' },
  'src/__tests__/subagent-stays.rig.test.ts': { sleeps: 2, why: "the sleeper's queue settle — asserts after" },
  'src/__tests__/subagent-tree.rig.test.ts': { sleeps: 4, why: 'the tree settle family — asserts after' },
  'src/__tests__/subagent-verbs.rig.test.ts': { sleeps: 1, why: "the verb's reply settle — its assert is the failing end" },
  'src/__tests__/subagent-wait.rig.test.ts': { sleeps: 3, why: "the waiting child's settle — asserts after" },
  'src/__tests__/subagent-wake.rig.test.ts': { sleeps: 2, why: 'the wake settle — asserts after' },
  'src/__tests__/subagent-watch.e2e.test.ts': { sleeps: 3, why: 'the watch redraw settles (beside the PAGE_UP act loop) — asserts after' },
  'src/__tests__/subagent.e2e.test.ts': { sleeps: 2, why: 'the child start settle — asserts after' },
  'src/__tests__/subagent.rig.test.ts': { sleeps: 3, why: 'the tree settle — asserts after' },
  'src/__tests__/task-child.rig.test.ts': { sleeps: 6, why: 'inbox-retry windows and the task settle — asserts after' },
  'src/__tests__/task-home.rig.test.ts': { sleeps: 1, why: "the task's home settle — its assert is the failing end" },
  'src/__tests__/tool-status.e2e.test.ts': { sleeps: 1, why: 'the word-stability window: the claim is that it does NOT move — a negative claim needs a window (the expects are its end)' },
  'src/assistant/__tests__/child-schedule.test.ts': { sleeps: 1, why: 'the schedule settle — its assert is the failing end' },
  'src/assistant/__tests__/child-stop.test.ts': { sleeps: 2, why: 'the stop settle — asserts after' },
  'src/assistant/__tests__/conversation-session.test.ts': { sleeps: 3, why: 'the save settles — asserts after' },
  'src/assistant/__tests__/conversation-shell.test.ts': { sleeps: 3, why: 'the shell settle — asserts after' },
  'src/assistant/__tests__/conversation-state.test.ts': { sleeps: 5, why: 'the state settles — asserts after' },
  'src/assistant/__tests__/conversation-turn.test.ts': { sleeps: 4, why: 'the turn settles — asserts after' },
  'src/assistant/__tests__/interactive.test.ts': { sleeps: 1, why: "the signal hold's own clock — its assert is the failing end" },
  'src/assistant/__tests__/registry-slots.test.ts': { sleeps: 3, why: 'zero-delay yield polls that give up INTO an assert (the queue move), never into green' },
  'src/assistant/__tests__/shell-job.test.ts': { sleeps: 4, why: 'the SIGTERM grace (a real 2 s) and process settles beside until (the bounded probe its callers assert)' },
  'src/assistant/__tests__/shell.test.ts': { sleeps: 1, why: 'the bounded probe until its callers assert' },
  'src/loader/__tests__/build-runtime.test.ts': { sleeps: 4, why: "the late plugin's own bun on a real clock — the asserts after are the ends" },
  'src/loader/__tests__/tools-shell-background.test.ts': { sleeps: 1, why: 'the bounded probe until its callers assert' },
  'src/remote/__tests__/transport-socket.test.ts': { sleeps: 1, why: 'the socket connect on a real clock — its assert is the failing end' },
  'src/remote/__tests__/transport-stdio.test.ts': { sleeps: 2, why: "the child process's stdio settle — asserts after" },
  'src/runtime/__tests__/console-log.test.ts': { sleeps: 2, why: 'an absence window ("no redraw happened") and the bridge settle — the asserts after are the ends' },
  'src/runtime/__tests__/screens.test.ts': { sleeps: 3, why: 'the screen settles — asserts after' },
  'src/runtime/__tests__/work-owner.test.ts': { sleeps: 4, why: 'the owner settles — asserts after' },
  'src/server/__tests__/client.test.ts': { sleeps: 2, why: 'the client settle — asserts after' },
  'src/server/__tests__/daemon-stop.test.ts': { sleeps: 1, why: "the daemon's stop settle — its assert is the failing end" },
  'src/server/__tests__/local.test.ts': { sleeps: 1, why: "the watch draw-budget's yield poll — gives up into its own held! assert, never green" },
  'src/server/__tests__/pipeline-live.test.ts': { sleeps: 2, why: "the daemon's runs poll (a verb per read) and one settle — the asserts after are the ends" },
  'src/views/__tests__/modals.test.ts': { sleeps: 4, why: 'the box-measure redraw yield polls ("let that render run first") — the asserts after are the ends' },
};

test('every blind sleep is named in the ledger', () => {
  const entries = new Map(Object.entries(SLEEP_DEBT));
  const wrong: string[] = [];
  for (const f of TREES.flatMap((dir) => sleepFiles(dir))) {
    // This file names the rules, so it spells waits inside its own patterns and rows.
    if (f === self) continue;
    const n = blindSleeps(f);
    const row = entries.get(rel(f));
    if (!row) { if (n) wrong.push(`${rel(f)}: ${n} blind sleep(s) NOBODY named — a blind sleep is a debt: settleUntil-family, or a named bound whose end fails, with a row in SLEEP_DEBT`); continue; }
    entries.delete(rel(f));
    if (row.sleeps !== n) wrong.push(`${rel(f)}: found ${n}, named ${row.sleeps} — convert the new debt to settleUntil or say so in the row (a shrunk count means the row lies)`);
  }
  for (const [f] of entries) wrong.push(`${f}: named but holding no blind sleep — the row lies, drop it`);
  expect(wrong).toEqual([]);
});
